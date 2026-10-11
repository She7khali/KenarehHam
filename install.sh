#!/usr/bin/env bash
# Kenareham configuration: asks (or reads) the deployment mode and generates all secrets, .env and the
# LiveKit config. It does not install Docker or start anything: use ./setup-server.sh for the full setup.
#
# Non-interactive use (what setup-server.sh does):
#   KENAREHAM_MODE=public KENAREHAM_DOMAIN=chat.example.com ./install.sh --if-missing
#   KENAREHAM_MODE=lan    KENAREHAM_DOMAIN=192.168.1.10 KENAREHAM_NODE_IP=192.168.1.10 ./install.sh
#
# Existing secrets are never overwritten.
set -euo pipefail
cd "$(dirname "$0")"

die() { echo "ERROR: $*" >&2; exit 1; }

IF_MISSING=0
for arg in "$@"; do
  case "$arg" in
    --if-missing) IF_MISSING=1 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $arg" ;;
  esac
done

command -v openssl >/dev/null || die "openssl is required."

if [[ -f .env ]]; then
  if [[ "$IF_MISSING" == 1 ]]; then
    echo "Kenareham is already configured (.env exists): keeping it."
    exit 0
  fi
  die ".env already exists. Remove it (and deploy/secrets/*) to reconfigure. Existing secrets are never overwritten."
fi

MODE="${KENAREHAM_MODE:-}"
DOMAIN="${KENAREHAM_DOMAIN:-}"
NODE_IP="${KENAREHAM_NODE_IP:-}"

if [[ -z "$MODE" ]]; then
  [[ -t 0 ]] || die "No terminal and KENAREHAM_MODE is not set (use public or lan)."
  echo "Kenareham installer"
  echo "  1) public : server has a public domain name (automatic Let's Encrypt HTTPS)"
  echo "  2) lan    : no public domain/internet (LAN, VPN, home server; internal HTTPS certificate)"
  read -rp "Choose mode [1/2]: " choice
  case "$choice" in
    1) MODE=public ;;
    2) MODE=lan ;;
    *) die "Invalid choice." ;;
  esac
fi

case "$MODE" in
  public)
    if [[ -z "$DOMAIN" ]]; then
      [[ -t 0 ]] || die "KENAREHAM_DOMAIN is required in public mode."
      read -rp "Domain name (e.g. chat.example.com): " DOMAIN
    fi
    [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || die "'$DOMAIN' does not look like a domain name."
    TLS=""
    ;;
  lan)
    if [[ -z "$DOMAIN" ]]; then
      [[ -t 0 ]] || die "KENAREHAM_DOMAIN (hostname or IP) is required in lan mode."
      read -rp "Hostname or IP clients will use (e.g. kenareham.lan or 192.168.1.10): " DOMAIN
    fi
    [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid hostname/IP: '$DOMAIN' (use letters, digits, dots and dashes; for example 192.168.1.10 or kenareham.lan)."
    TLS="internal"
    ;;
  *) die "KENAREHAM_MODE must be 'public' or 'lan' (got '$MODE')." ;;
esac

if [[ "$MODE" == lan && -z "$NODE_IP" ]]; then
  # LiveKit must advertise an address clients can reach; without internet it cannot discover one.
  NODE_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)"
  if [[ -z "$NODE_IP" && "$DOMAIN" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then NODE_IP="$DOMAIN"; fi
fi

# New secrets next to an existing database would lock you out of it (the password no longer matches) or, worse for the
# master key, make every stored message and file unreadable. If the secrets are missing but Docker already holds this
# installation's data volumes, stop and say what to do instead of silently generating new ones.
if [[ ! -f deploy/secrets/db_password || ! -f deploy/secrets/master_key ]] && command -v docker >/dev/null 2>&1; then
  project="$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  for vol in "${COMPOSE_PROJECT_NAME:-$project}_pg_data" kenareham_pg_data; do
    if docker volume inspect "$vol" >/dev/null 2>&1 && [[ "${KENAREHAM_NEW_SECRETS:-}" != "yes" ]]; then
      die "Docker already has a database volume ('$vol') from an earlier installation, but deploy/secrets is missing or incomplete.
New secrets would not match that database, and a new master key would make its encrypted data unreadable.
  - Restore your old deploy/secrets folder (and .env), or
  - if the old data does not matter, start fresh: docker compose down -v   (this DELETES the old database and files), then run this again."
    fi
  done
fi

umask 077
mkdir -p deploy/secrets deploy/livekit
gen() { [[ -f "deploy/secrets/$1" ]] || openssl rand -hex "$2" > "deploy/secrets/$1"; }
gen db_password 24
gen redis_password 24
gen master_key 32          # 32 bytes -> 64 hex chars. BACK THIS UP: without it, encrypted data cannot be read.
gen livekit_api_key 8
gen livekit_api_secret 32
# The API container runs as a non-root user and must be able to read its secrets (mounted from these files).
# The directory stays private (700), so other users on the host still cannot reach them.
chmod 700 deploy/secrets
chmod 644 deploy/secrets/*

cat > .env <<EOF
KENAREHAM_MODE=$MODE
KENAREHAM_DOMAIN=$DOMAIN
KENAREHAM_TLS=$TLS
EOF

KEY=$(cat deploy/secrets/livekit_api_key)
SECRET=$(cat deploy/secrets/livekit_api_secret)
{
  echo "port: 7880"
  echo "rtc:"
  echo "  tcp_port: 7881"
  echo "  port_range_start: 50000"
  echo "  port_range_end: 50100"
  if [[ "$MODE" == public ]]; then
    echo "  use_external_ip: true"
  else
    echo "  use_external_ip: false"
    [[ -n "$NODE_IP" ]] && echo "  node_ip: $NODE_IP"
  fi
  echo "turn:"
  echo "  enabled: true"
  echo "  udp_port: 3478"
  echo "keys:"
  echo "  $KEY: $SECRET"
} > deploy/livekit/livekit.yaml

echo
echo "Configured: mode=$MODE domain=$DOMAIN${NODE_IP:+ node_ip=$NODE_IP}"
echo "Secrets are in deploy/secrets/ (directory mode 700). IMPORTANT: back up deploy/secrets/master_key somewhere safe and offline."
if [[ "${KN_FROM_SETUP:-}" != 1 ]]; then
  echo
  echo "Next: docker compose up -d --build, or run ./setup-server.sh to do the whole server setup."
fi
