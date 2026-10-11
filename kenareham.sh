#!/usr/bin/env bash
# =============================================================================
# kenareham.sh: day-to-day management of a Kenareham server installed with setup-server.sh
#
#   ./kenareham.sh status     containers and their health
#   ./kenareham.sh logs [svc] follow the logs (svc: api, caddy, postgres, redis, livekit)
#   ./kenareham.sh up         start everything (builds if needed)
#   ./kenareham.sh down       stop everything (data is kept)
#   ./kenareham.sh restart [svc]
#   ./kenareham.sh update     pull the latest code, rebuild, restart (a database backup is taken first)
#   ./kenareham.sh token      show the one-time owner setup token (only valid before the owner exists)
#   ./kenareham.sh doctor     check the installation and report problems (includes diagnose)
#   ./kenareham.sh diagnose   read the container logs for known problems and say how to fix them
#   ./kenareham.sh ca         export the internal certificate authority (LAN mode) to kenareham-root-ca.crt
#   ./kenareham.sh backup-db  write a compressed SQL dump to ./backups/ (see note below)
#   ./kenareham.sh clamav on|off|status   optional antivirus scanner for uploads
#
# Note on backups: the dump holds messages still encrypted with the master key. Keep
# deploy/secrets/master_key backed up separately and offline: a dump is useless without it.
# Uploaded files live in the "uploads" Docker volume (also encrypted); the dump does not include them.
# =============================================================================
# shellcheck disable=SC2015  # "cmd && ok || bad": ok/bad only print, so they cannot fail
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

if [[ -t 1 ]]; then BOLD=$'\033[1m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'; else BOLD=""; RED=""; GREEN=""; YELLOW=""; RESET=""; fi
ok()   { printf '%s✔%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$RESET" "$*"; }
bad()  { printf '%s✘%s %s\n' "$RED" "$RESET" "$*"; PROBLEMS=$((PROBLEMS + 1)); }
die()  { printf '%sERROR:%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }
PROBLEMS=0

ORIGINAL_ARGS=("$@")
cmd="${1:-help}"; shift || true

if [[ "$cmd" == help || "$cmd" == -h || "$cmd" == --help ]]; then
  sed -n '2,/^# ====.*$/p' "$0" | sed '1d;$d' | sed 's/^# \{0,1\}//'
  exit 0
fi

[[ -f docker-compose.yml ]] || die "Run this from the Kenareham folder (docker-compose.yml not found)."
command -v docker >/dev/null 2>&1 || die "Docker is not installed. Run ./setup-server.sh first."

# The secrets and .env are readable by root only: use sudo automatically when needed.
if ! docker info >/dev/null 2>&1 || { [[ -f .env && ! -r .env ]]; }; then
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then exec sudo -E bash "$0" "${ORIGINAL_ARGS[@]}"; fi
fi

dc() { docker compose "$@"; }

# Reads the recent container logs for problems we have seen on real servers and says what to do about each.
# Prints nothing when it finds nothing it recognizes. Returns the number of recognized problems through FOUND.
FOUND=0
diagnose_logs() {
  local svc log
  hit() { # hit SERVICE REGEX MESSAGE
    if grep -Eqi "$2" <<<"$log"; then bad "$1: $3"; FOUND=$((FOUND + 1)); fi
  }
  for svc in api postgres redis caddy livekit; do
    log="$(dc logs --no-log-prefix --since 30m --tail 300 "$svc" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' || true)"
    [[ -n "$log" ]] || continue
    case "$svc" in
      api)
        hit api 'password authentication failed|28P01' "the database password in deploy/secrets/db_password is not the one the database was created with (the secrets folder was replaced after the first start). Restore the old deploy/secrets, or erase the data and start clean: sudo ./setup-server.sh --fresh"
        hit api 'EACCES|permission denied.*(/data/uploads|uploads)' "the uploads volume is not writable by the API. Fix its owner: docker run --rm -v kenareham_uploads:/d alpine chown -R 1000:1000 /d   (then ./kenareham.sh restart api)"
        hit api 'MASTER_KEY|master key' "the master key is missing or invalid. It must be 64 hex characters in deploy/secrets/master_key"
        hit api 'ECONNREFUSED.*(5432|6379)|getaddrinfo (ENOTFOUND|EAI_AGAIN) (postgres|redis)' "the API cannot reach the database or Redis yet. Wait a minute; if it persists check ./kenareham.sh logs postgres redis"
        hit api 'out of memory|heap out of memory' "the API ran out of memory. Add RAM or swap."
        ;;
      postgres)
        hit postgres 'No space left on device' "the disk is full. Free some space (docker system prune -f removes unused images)."
        hit postgres 'could not (open|create).*Permission denied|data directory.*Permission denied|chmod.*Permission denied' "the database volume has the wrong owner. If it holds nothing you need: ./kenareham.sh down, docker volume rm kenareham_pg_data, then start again."
        ;;
      redis)
        hit redis 'Permission denied' "the Redis volume is not writable. Safe to reset (it only holds sessions): ./kenareham.sh down, docker volume rm kenareham_redis_data, then ./kenareham.sh up."
        hit redis 'Can.t open the append only file|Bad file format' "the Redis data file is damaged. Safe to reset (sessions only): ./kenareham.sh down, docker volume rm kenareham_redis_data, then ./kenareham.sh up."
        ;;
      caddy)
        hit caddy 'address already in use' "Caddy cannot use port 80/443: another program holds it. Find it with: sudo ss -ltnp | grep -E ':(80|443) '"
        hit caddy '(ERROR|"level":"error").*(acme|obtain|certificate)|rateLimited|too many certificates' "no HTTPS certificate yet. Public mode needs the domain's A record to point at this server and ports 80 and 443 reachable from the internet (also in your provider's firewall)."
        hit caddy 'unable to open database|(ERROR|"level":"error").*permission denied' "Caddy's data volume is not writable. Reset it (it only holds certificates): ./kenareham.sh down, docker volume rm kenareham_caddy_data, then ./kenareham.sh up."
        ;;
      livekit)
        hit livekit 'address already in use' "LiveKit cannot bind its ports (7880, 7881, 3478/udp, 50000-50100/udp): another program uses one. Find it with: sudo ss -lntup | grep -E ':(7880|7881|3478) '"
        hit livekit '(yaml|unmarshal).*(error|cannot|failed)|(failed|unable) to (load|parse|read).*config|invalid config' "LiveKit rejected its config. Rewrite it: sudo ./setup-server.sh (keeps your secrets and data), then ./kenareham.sh restart livekit"
        ;;
    esac
  done
  if dmesg 2>/dev/null | tail -n 200 | grep -qi 'out of memory: killed process'; then
    bad "the kernel killed a process for lack of memory recently. The server needs more RAM (or swap)."; FOUND=$((FOUND + 1))
  fi
  return 0
}
domain() { grep -E '^KENAREHAM_DOMAIN=' .env 2>/dev/null | cut -d= -f2-; }
mode()   { grep -E '^KENAREHAM_MODE=' .env 2>/dev/null | cut -d= -f2-; }

case "$cmd" in
  status)
    dc ps
    echo
    for s in postgres redis api caddy livekit; do
      id="$(dc ps -q "$s" 2>/dev/null | head -1)"
      if [[ -z "$id" ]]; then bad "$s: not running"; continue; fi
      h="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id")"
      [[ "$h" == healthy || "$h" == running ]] && ok "$s: $h" || bad "$s: $h"
    done
    ;;

  logs)
    dc logs --tail 100 -f "$@"
    ;;

  up)
    dc up -d --build
    ;;

  down)
    dc down
    ;;

  restart)
    dc restart "$@"
    ;;

  token)
    t="$(dc logs --no-log-prefix api 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | awk '/one-time token/ {found=1; next} found && NF {t=$1; found=0} END {print t}')"
    if [[ -n "$t" ]]; then
      echo "Open https://$(domain)/setup and enter:"
      echo "  $t"
      echo "(It only works while no owner account exists. Restarting the API creates a fresh token.)"
    else
      echo "No setup token in the logs: the owner account probably exists already."
    fi
    ;;

  clamav)
    # Antivirus is opt-in: this only starts the scanner. Uploads are scanned where the owner
    # requires it (Admin > Settings, per server, or per user).
    [[ -f .env ]] || die ".env missing: run ./setup-server.sh first."
    set_env() { # set_env KEY VALUE: replace or append in .env
      if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
    }
    drop_env() { sed -i "/^$1=/d" .env; }
    case "${1:-status}" in
      on)
        set_env COMPOSE_PROFILES clamav
        set_env CLAMAV_HOST clamav
        dc up -d clamav api
        ok "ClamAV started. The first start downloads the virus signatures (a few minutes, ~1-2 GB RAM)."
        echo "Then switch scanning on in the admin dashboard: Settings > Files and antivirus."
        ;;
      off)
        drop_env COMPOSE_PROFILES
        drop_env CLAMAV_HOST
        dc stop clamav 2>/dev/null || true
        dc rm -f clamav >/dev/null 2>&1 || true
        dc up -d api
        warn "ClamAV is off. Anything that requires a scan will now refuse uploads until it is back on."
        ;;
      status)
        id="$(dc ps -q clamav 2>/dev/null | head -1)"
        if [[ -z "$id" ]]; then echo "ClamAV: not running (enable with ./kenareham.sh clamav on)"; else
          docker inspect -f 'ClamAV: {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id"
        fi
        ;;
      *) die "Usage: ./kenareham.sh clamav on|off|status" ;;
    esac
    ;;

  backup-db)
    mkdir -p backups
    umask 077
    out="backups/kenareham-$(date +%Y%m%d-%H%M%S).sql.gz"
    dc exec -T postgres pg_dump -U kenareham kenareham | gzip > "$out"
    ok "Wrote $out ($(du -h "$out" | cut -f1)). Messages inside are still encrypted; keep deploy/secrets/master_key safe too."
    ;;

  update)
    if [[ -d .git ]]; then
      echo "Taking a database backup first..."
      "$0" backup-db || warn "Backup failed: continuing anyway is your call."
      read -rp "Pull the latest code and rebuild? [y/N] " a
      [[ "$a" =~ ^[Yy] ]] || { echo "Cancelled."; exit 0; }
      git pull --ff-only
    else
      warn "This folder is not a git checkout: rebuilding from the files that are here."
    fi
    dc up -d --build
    docker image prune -f >/dev/null
    ok "Updated. Check it with: ./kenareham.sh status"
    ;;

  ca)
    [[ "$(mode)" == lan ]] || warn "This server is not in LAN mode: browsers already trust public certificates."
    id="$(dc ps -q caddy | head -1)"
    [[ -n "$id" ]] || die "Caddy is not running."
    docker cp "$id:/data/caddy/pki/authorities/local/root.crt" ./kenareham-root-ca.crt
    ok "Wrote kenareham-root-ca.crt. Install it as a trusted root certificate on every device (browsers need it for https://$(domain))."
    ;;

  diagnose)
    echo "${BOLD}Kenareham diagnose${RESET} (looking for known problems in the logs)"
    diagnose_logs
    if (( FOUND == 0 )); then ok "No known problems in the recent logs."; else printf '\n%s%d known problem(s) found.%s\n' "$RED" "$FOUND" "$RESET"; exit 1; fi
    ;;

  doctor)
    echo "${BOLD}Kenareham doctor${RESET}"
    [[ -f .env ]] && ok ".env present (mode=$(mode), domain=$(domain))" || bad ".env missing: run ./setup-server.sh"
    for f in db_password redis_password master_key livekit_api_key livekit_api_secret; do
      [[ -s "deploy/secrets/$f" ]] && ok "secret $f present" || bad "secret $f missing"
    done
    if [[ -s deploy/secrets/master_key ]]; then
      [[ "$(tr -d '\r\n' < deploy/secrets/master_key | wc -c)" -eq 64 ]] && ok "master_key has the right length" || bad "master_key must be 64 hex characters"
    fi
    [[ -f deploy/livekit/livekit.yaml ]] && ok "livekit.yaml present" || bad "deploy/livekit/livekit.yaml missing"
    dc config -q 2>/dev/null && ok "docker-compose.yml is valid" || bad "docker-compose.yml has errors (docker compose config)"
    for s in postgres redis api caddy livekit; do
      id="$(dc ps -q "$s" 2>/dev/null | head -1)"
      if [[ -z "$id" ]]; then bad "$s is not running"; continue; fi
      h="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id")"
      [[ "$h" == healthy || "$h" == running ]] && ok "$s $h" || bad "$s is $h"
    done
    if [[ -n "$(domain)" ]]; then
      body="$(curl -ksS --max-time 10 --resolve "$(domain):443:127.0.0.1" "https://$(domain)/api/health" 2>/dev/null || true)"
      [[ "$body" == *'"status":"ok"'* ]] && ok "https://$(domain)/api/health answers" || bad "https://$(domain)/api/health does not answer"
    fi
    # Voice and video: LiveKit answers locally, its config is current, the firewall lets the media through
    if curl -fsS --max-time 5 http://127.0.0.1:7880/ >/dev/null 2>&1; then ok "LiveKit answers on port 7880"; else bad "LiveKit does not answer on 127.0.0.1:7880 (voice and video will not work)"; fi
    if [[ -f deploy/livekit/livekit.yaml ]] && ! grep -q 'relay_range_start' deploy/livekit/livekit.yaml; then
      bad "livekit.yaml is from an older version (no TURN relay range): run  sudo ./setup-server.sh  to refresh it, then ./kenareham.sh restart livekit"
    fi
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
      for p in 7881/tcp 3478/udp 50000:50100/udp 50200:50300/udp; do
        ufw status 2>/dev/null | grep -qE "^${p}[[:space:]]+ALLOW" && ok "firewall allows $p (voice/video)" || bad "firewall does not allow $p (voice/video): run  sudo ./setup-server.sh  again"
      done
    fi
    if command -v timedatectl >/dev/null 2>&1; then
      [[ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" == no ]] && bad "the clock is not synchronized (certificates and logins break): sudo timedatectl set-ntp true"
    fi
    diagnose_logs
    free_gb=$(df -P . | awk 'NR==2 {printf "%d", $4/1024/1024}')
    (( free_gb >= 5 )) && ok "${free_gb} GB free disk" || bad "only ${free_gb} GB free disk"
    if command -v ufw >/dev/null 2>&1; then
      ufw status 2>/dev/null | grep -q "Status: active" && ok "firewall (ufw) active" || warn "ufw is installed but not active"
    fi
    for p in 5432 6379 3000; do
      if command -v ss >/dev/null 2>&1 && ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(^|[^0-9])0\.0\.0\.0:$p$|\[::\]:$p$|\*:$p$"; then bad "port $p is listening on all interfaces (it should stay internal)"; fi
    done
    echo
    if (( PROBLEMS == 0 )); then ok "No problems found."; else printf '%s%d problem(s) found.%s\n' "$RED" "$PROBLEMS" "$RESET"; exit 1; fi
    ;;

  *)
    die "Unknown command '$cmd'. Try: ./kenareham.sh help"
    ;;
esac
