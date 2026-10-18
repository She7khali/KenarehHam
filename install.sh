#!/usr/bin/env bash
# Kenareham configuration: asks (or reads) the deployment mode and generates all secrets, .env and the
# LiveKit config. It does not install Docker or start anything: use ./setup-server.sh for the full setup.
#
# Non-interactive use (what setup-server.sh does):
#   KENAREHAM_MODE=public KENAREHAM_DOMAIN=chat.example.com ./install.sh --if-missing
#   KENAREHAM_MODE=lan    KENAREHAM_DOMAIN=192.168.1.10 KENAREHAM_NODE_IP=192.168.1.10 ./install.sh
#
# Existing secrets are never overwritten. When Kenareham is already configured, --if-missing keeps .env and the
# secrets but rewrites deploy/livekit/livekit.yaml (it is derived from them), so config changes in a newer version apply.
set -euo pipefail
cd "$(dirname "$0")"

die() { echo "ERROR: $*" >&2; exit 1; }

IF_MISSING=0
for arg in "$@"; do
  case "$arg" in
    --if-missing) IF_MISSING=1 ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $arg" ;;
  esac
done

command -v openssl >/dev/null || die "openssl is required."

# Voice/video ports. setup-server.sh opens exactly these (keep both files in step).
RTC_TCP_PORT=7881
RTC_UDP_START=50000
RTC_UDP_END=50100
TURN_UDP_PORT=3478
TURN_RELAY_START=50200
TURN_RELAY_END=50300

# Derived from .env and the secrets, so it is safe to rewrite at any time.
write_livekit_config() { # write_livekit_config MODE NODE_IP
  local mode="$1" node_ip="$2" key secret
  key=$(cat deploy/secrets/livekit_api_key)
  secret=$(cat deploy/secrets/livekit_api_secret)
  mkdir -p deploy/livekit
  {
    echo "port: 7880"
    echo "rtc:"
    echo "  tcp_port: $RTC_TCP_PORT"
    echo "  port_range_start: $RTC_UDP_START"
    echo "  port_range_end: $RTC_UDP_END"
    if [[ "$mode" == public && -z "$node_ip" ]]; then
      # LiveKit asks a STUN server (Google's by default) for this server's public address. If that is not reachable from
      # the server (some countries), pass --node-ip <public address> to setup-server.sh and it is used instead.
      echo "  use_external_ip: true"
    else
      echo "  use_external_ip: false"
      [[ -n "$node_ip" ]] && echo "  node_ip: $node_ip"
    fi
    echo "turn:"
    echo "  enabled: true"
    echo "  udp_port: $TURN_UDP_PORT"
    # Without this LiveKit relays on UDP 30000-40000, which the firewall rules do not open.
    echo "  relay_range_start: $TURN_RELAY_START"
    echo "  relay_range_end: $TURN_RELAY_END"
    echo "keys:"
    echo "  $key: $secret"
  } > deploy/livekit/livekit.yaml
}

env_value() { grep -E "^$1=" .env 2>/dev/null | head -1 | cut -d= -f2- | tr -d '\r' || true; }

detect_ip() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true
}

if [[ -f .env ]]; then
  if [[ "$IF_MISSING" == 1 ]]; then
    echo "Kenareham is already configured (.env exists): keeping it."
    # the API (user id 1000) writes its logs here; without this Docker would create the folder owned by root
    mkdir -p deploy/logs
    if chown 1000:1000 deploy/logs 2>/dev/null; then chmod 750 deploy/logs; else chmod 777 deploy/logs; fi
    if [[ -f deploy/secrets/livekit_api_key && -f deploy/secrets/livekit_api_secret ]]; then
      cur_mode="$(env_value KENAREHAM_MODE)"
      cur_ip="$(env_value KENAREHAM_NODE_IP)"
      [[ -n "$cur_ip" ]] || cur_ip="$(awk '$1 == "node_ip:" {print $2; exit}' deploy/livekit/livekit.yaml 2>/dev/null || true)"
      if [[ "$cur_mode" == lan && -z "$cur_ip" ]]; then cur_ip="$(detect_ip)"; fi
      if [[ "$cur_mode" == public || "$cur_mode" == lan ]]; then
        write_livekit_config "$cur_mode" "$cur_ip"
        grep -q '^KENAREHAM_NODE_IP=' .env || { [[ "$cur_mode" == lan && -n "$cur_ip" ]] && echo "KENAREHAM_NODE_IP=$cur_ip" >> .env || true; }
        echo "Refreshed deploy/livekit/livekit.yaml."
      fi
    fi
    exit 0
  fi
  die ".env already exists. Remove it (and deploy/secrets/*) to reconfigure. Existing secrets are never overwritten."
fi

MODE="${KENAREHAM_MODE:-}"
DOMAIN="${KENAREHAM_DOMAIN:-}"
NODE_IP="${KENAREHAM_NODE_IP:-}"

# People paste what they see in a browser: accept "https://Chat.Example.com/" and reduce it to the host name.
clean_host() {
  local h="$1"
  h="${h#http://}"; h="${h#https://}"; h="${h%%/*}"; h="${h%.}"
  printf '%s' "$h" | tr '[:upper:]' '[:lower:]'
}

# A value copied from instructions ("VM_IP", "<your-domain>", "YOUR.DOMAIN.HERE") is not an address.
reject_placeholder() {
  local h="$1"
  if [[ "$h" == *"<"* || "$h" == *">"* || "$h" == *"_"* || "$h" =~ ^(your|my|vm|server)[-.]?(domain|ip|server|address|host)([-.]|$) || "$h" =~ ^(ip|domain|address|host)$ ]]; then
    die "'$h' looks like a placeholder from the instructions, not a real address. Use the server's actual IP (for example 192.168.1.10) or domain name (for example chat.example.com)."
  fi
}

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
    DOMAIN="$(clean_host "$DOMAIN")"
    reject_placeholder "$DOMAIN"
    [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ ]] || die "'$DOMAIN' does not look like a domain name."
    TLS=""
    ;;
  lan)
    if [[ -z "$DOMAIN" ]]; then
      DOMAIN="$(detect_ip)"
      if [[ -t 0 ]]; then
        read -rp "Hostname or IP clients will use [${DOMAIN:-e.g. 192.168.1.10}]: " answer
        DOMAIN="${answer:-$DOMAIN}"
      fi
      [[ -n "$DOMAIN" ]] || die "KENAREHAM_DOMAIN (hostname or IP) is required in lan mode."
    fi
    DOMAIN="$(clean_host "$DOMAIN")"
    reject_placeholder "$DOMAIN"
    [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "Invalid hostname/IP: '$DOMAIN' (use letters, digits, dots and dashes; for example 192.168.1.10 or kenareham.lan)."
    TLS="internal"
    ;;
  *) die "KENAREHAM_MODE must be 'public' or 'lan' (got '$MODE')." ;;
esac

if [[ "$MODE" == lan && -z "$NODE_IP" ]]; then
  # LiveKit must advertise an address clients can reach; without internet it cannot discover one.
  NODE_IP="$(detect_ip)"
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
  - if the old data does not matter, start fresh: sudo ./setup-server.sh --fresh   (this DELETES the old database and files)."
    fi
  done
fi

umask 077
mkdir -p deploy/secrets deploy/livekit deploy/status deploy/logs
chmod 755 deploy/status
# The API container (user id 1000) writes its log files here, one file per kind of event (docs/LOGGING.md).
if chown 1000:1000 deploy/logs 2>/dev/null; then chmod 750 deploy/logs; else chmod 777 deploy/logs; fi
gen() { [[ -f "deploy/secrets/$1" ]] || openssl rand -hex "$2" > "deploy/secrets/$1"; }
gen db_password 24
gen redis_password 24
if [[ -n "${KENAREHAM_MASTER_KEY_FILE:-}" ]]; then
  # Moving to a new server: keep the old master key so the old data and backups stay readable.
  [[ -r "$KENAREHAM_MASTER_KEY_FILE" ]] || die "Cannot read the master key file: $KENAREHAM_MASTER_KEY_FILE"
  provided="$(tr -d '[:space:]' < "$KENAREHAM_MASTER_KEY_FILE")"
  [[ "$provided" =~ ^[0-9a-fA-F]{64}$ ]] || die "The master key file must hold exactly 64 hex characters."
  if [[ -f deploy/secrets/master_key && "$(cat deploy/secrets/master_key)" != "$provided" ]]; then die "deploy/secrets/master_key already exists and is different: refusing to replace it."; fi
  printf '%s' "$provided" > deploy/secrets/master_key
fi
gen master_key 32          # 32 bytes -> 64 hex chars. BACK THIS UP: without it, encrypted data and backups cannot be read.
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
BACKUP_KEEP=14
EOF
[[ -n "$NODE_IP" ]] && echo "KENAREHAM_NODE_IP=$NODE_IP" >> .env

write_livekit_config "$MODE" "$NODE_IP"

echo
echo "Configured: mode=$MODE domain=$DOMAIN${NODE_IP:+ node_ip=$NODE_IP}"
echo "Secrets are in deploy/secrets/ (directory mode 700). IMPORTANT: back up deploy/secrets/master_key somewhere safe and offline."
if [[ "${KN_FROM_SETUP:-}" != 1 ]]; then
  echo
  echo "Next: docker compose up -d --build, or run ./setup-server.sh to do the whole server setup."
fi
