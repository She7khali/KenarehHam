#!/usr/bin/env bash
# Kenareham installer: checks prerequisites, asks the deployment mode, and generates all secrets.
set -euo pipefail
cd "$(dirname "$0")"

die() { echo "ERROR: $*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker is not installed. See https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 plugin is required."
command -v openssl >/dev/null || die "openssl is required."

if [[ -f .env ]]; then
  die ".env already exists. Remove it (and deploy/secrets/*) to reinstall. Existing secrets are never overwritten."
fi

echo "Kenareham installer"
echo "  1) public : server has a public domain name (automatic Let's Encrypt HTTPS)"
echo "  2) lan    : no public domain/internet (LAN, VPN, home server; internal HTTPS certificate)"
read -rp "Choose mode [1/2]: " choice

case "$choice" in
  1)
    MODE=public
    read -rp "Domain name (e.g. chat.example.com): " DOMAIN
    [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "That does not look like a domain name."
    TLS=""
    ;;
  2)
    MODE=lan
    read -rp "Hostname or IP clients will use (e.g. kenareham.lan or 192.168.1.10): " DOMAIN
    [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die "Invalid hostname/IP."
    TLS="internal"
    ;;
  *) die "Invalid choice." ;;
esac

umask 077
mkdir -p deploy/secrets
gen() { [[ -f "deploy/secrets/$1" ]] || openssl rand -hex "$2" > "deploy/secrets/$1"; }
gen db_password 24
gen redis_password 24
gen master_key 32          # 32 bytes -> 64 hex chars. BACK THIS UP: without it, encrypted data cannot be read.
gen livekit_api_key 8
gen livekit_api_secret 32

cat > .env <<EOF
KENAREHAM_MODE=$MODE
KENAREHAM_DOMAIN=$DOMAIN
KENAREHAM_TLS=$TLS
EOF

KEY=$(cat deploy/secrets/livekit_api_key)
SECRET=$(cat deploy/secrets/livekit_api_secret)
cat > deploy/livekit/livekit.yaml <<EOF
port: 7880
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50100
  use_external_ip: $([[ "$MODE" == public ]] && echo true || echo false)
turn:
  enabled: true
  udp_port: 3478
keys:
  $KEY: $SECRET
EOF

echo
echo "Done. Next:"
echo "  docker compose up -d --build"
echo "  docker compose logs api | grep -A4 'first-time setup'   # prints your one-time owner setup token"
echo "Then open https://$DOMAIN/setup to create the owner account."
echo
echo "Open these firewall ports: 80/tcp, 443/tcp+udp, 3478/udp, 7881/tcp, 50000-50100/udp"
echo "IMPORTANT: back up deploy/secrets/master_key somewhere safe and offline."
if [[ "$MODE" == lan ]]; then
  echo "LAN mode: after first start, export the root certificate (docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .)"
  echo "and install it on each device so browsers trust https://$DOMAIN"
fi
