#!/usr/bin/env bash
# =============================================================================
# kenareham.sh: day-to-day management of a Kenareham server installed with setup-server.sh
#
#   ./kenareham.sh status     containers and their health
#   ./kenareham.sh logs [svc] follow the logs (svc: api, caddy, postgres, redis, livekit)
#   ./kenareham.sh up         start everything (builds if needed)
#   ./kenareham.sh down       stop everything (data is kept)
#   ./kenareham.sh restart [svc]
#   ./kenareham.sh update [--no-backup]   take a backup, pull the latest code, rebuild, restart, wait until healthy
#   ./kenareham.sh token      show the one-time owner setup token (only valid before the owner exists)
#   ./kenareham.sh doctor     check the installation and report problems (includes diagnose)
#   ./kenareham.sh diagnose   read the container logs for known problems and say how to fix them
#   ./kenareham.sh ca         export the internal certificate authority (LAN mode) to kenareham-root-ca.crt
#   ./kenareham.sh backup            encrypted backup of the database and uploaded files into ./backups/
#   ./kenareham.sh backup-list       list the backups
#   ./kenareham.sh backup-verify [folder|latest] [--deep]   check a backup is complete and readable (--deep: rehearse a restore)
#   ./kenareham.sh restore <folder>  replace everything with a backup (asks first; saves the current state first)
#   ./kenareham.sh backup-schedule on [HH:MM] | off | status   daily automatic backup (systemd timer)
#   ./kenareham.sh clamav on|off|status   optional antivirus scanner for uploads
#   ./kenareham.sh npm-mirror <url>|off|status   where the build downloads packages (for slow or blocked networks)
#   ./kenareham.sh report [--lines N]     ONE text block with everything needed to diagnose a problem (safe to paste: no secrets)
#   ./kenareham.sh log                    list the log files (one per kind of event) with sizes and problem counts
#   ./kenareham.sh log <kind> [N] [--problems]   the last N lines of one log (kinds: app http admin auth security error realtime voice push files jobs client backup ops)
#   ./kenareham.sh log find <text>        search every log for text, such as the reference shown with an error
#   ./kenareham.sh log follow <kind>      watch a log live
#
# Backups are encrypted with a key derived from deploy/secrets/master_key. Keep that key OFF this server too:
# without it a backup cannot be opened. See docs/BACKUPS.md.
# =============================================================================
# shellcheck disable=SC2015  # "cmd && ok || bad": ok/bad only print, so they cannot fail
set -euo pipefail
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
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
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then exec sudo -E bash "$SELF" "${ORIGINAL_ARGS[@]}"; fi
fi

dc() { docker compose "$@"; }

# ---------------------------------------------------------------------------
# Logs. The API writes one file per kind of event into deploy/logs (docs/LOGGING.md); the scripts add backup.log and ops.log.
# Lines look like:  2026-10-18T10:15:03.123Z WARN  auth.login_failed req=3fa9c01b ip=203.0.113.9 reason=wrong_password
# ---------------------------------------------------------------------------
LOG_HOST_DIR="deploy/logs"
LOG_KINDS="app http admin auth security error realtime voice push files jobs client backup ops"

log_desc() {
  case "$1" in
    app) echo "start, stop, settings, database and Redis connections" ;;
    http) echo "one line per request: method, route, status, time" ;;
    admin) echo "changes made in the admin area" ;;
    auth) echo "sign-in, sign-out, registration, passwords, two-step" ;;
    security) echo "refused requests: rate limits, forbidden, wrong origin" ;;
    error) echo "unexpected failures, each with a reference and a stack" ;;
    realtime) echo "live connections (chat updates)" ;;
    voice) echo "voice and video rooms, LiveKit calls" ;;
    push) echo "push notifications" ;;
    files) echo "uploads and the antivirus" ;;
    jobs) echo "background maintenance" ;;
    client) echo "problems reported by people's browsers" ;;
    backup) echo "backups and restores (written by kenareham.sh)" ;;
    ops) echo "update, doctor and report runs (written by kenareham.sh)" ;;
  esac
}
valid_kind() { case " $LOG_KINDS " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }

# The API container runs as user 1000 and writes here. Without this the Docker daemon would create the folder owned by root.
ensure_logs_dir() {
  mkdir -p "$LOG_HOST_DIR" 2>/dev/null || return 0
  if [[ "$(stat -c %u "$LOG_HOST_DIR" 2>/dev/null || echo 0)" != 1000 ]]; then
    { chown 1000:1000 "$LOG_HOST_DIR" 2>/dev/null && chmod 750 "$LOG_HOST_DIR" 2>/dev/null; } || chmod 777 "$LOG_HOST_DIR" 2>/dev/null || true
  fi
  return 0
}
ensure_logs_dir

# Same line format as the API's logs. Never fails the caller.
oplog() { # oplog KIND LEVEL event [key=value ...]
  local kind="$1" lvl="$2" ev="$3"; shift 3
  local f="$LOG_HOST_DIR/$kind.log"
  mkdir -p "$LOG_HOST_DIR" 2>/dev/null || return 0
  if [[ -f "$f" && "$(stat -c %s "$f" 2>/dev/null || echo 0)" -gt 5242880 ]]; then mv -f "$f" "$f.1" 2>/dev/null || true; fi
  printf '%s %-5s %s.%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$lvl" "$kind" "$ev" "$*" >> "$f" 2>/dev/null || true
  return 0
}

# One log, oldest line first: the rotated file (if there is one) and then the current file. Never fails.
read_log() { # read_log KIND
  local f="$LOG_HOST_DIR/$1.log"
  if [[ -f "$f.1" ]]; then cat "$f.1" 2>/dev/null || true; fi
  if [[ -f "$f" ]]; then cat "$f" 2>/dev/null || true; fi
  return 0
}

# How many ERROR or WARN lines a log has from the last 24 hours (the current file and the one before it).
count_recent() { # count_recent KIND ERROR|WARN
  local f="$LOG_HOST_DIR/$1.log" since
  since="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%S 2>/dev/null || echo 0000)"
  [[ -f "$f" ]] || { echo 0; return 0; }
  read_log "$1" | awk -v s="$since" -v l="$2" '$1 >= s && $2 == l' | wc -l | tr -d ' '
}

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
        hit api 'log_files_unavailable' "the API cannot write its log files in deploy/logs, so they only reach the container log. Fix: sudo chown -R 1000:1000 deploy/logs   (then ./kenareham.sh restart api)"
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
        hit caddy 'adapting config|parsing caddyfile|Caddyfile:[0-9]+' "Caddy rejected its configuration file (deploy/caddy/Caddyfile) and keeps restarting, so the website does not answer. The line is in the Caddy log: ./kenareham.sh logs caddy. Send it with ./kenareham.sh report."
        hit caddy 'address already in use' "Caddy cannot use port 80/443: another program holds it. Find it with: sudo ss -ltnp | grep -E ':(80|443) '"
        hit caddy '(ERROR|"level":"error").*(acme|obtain|certificate)|rateLimited|too many certificates' "no HTTPS certificate yet. Public mode needs the domain's A record to point at THIS server (check: nslookup <domain> must show this server's address, not a CDN's) and ports 80 and 443 reachable from the internet (also in your provider's firewall). If the DNS provider has a proxy or CDN switch (Cloudflare orange cloud, ArvanCloud), turn it OFF for this record."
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

# ---------------------------------------------------------------------------
# Backups. A backup is a folder in ./backups holding:
#   database.sql.gz.knb   the whole database (SQL dump, gzip), encrypted
#   uploads.tar.knb       every uploaded file (already encrypted per file), encrypted again as one archive
#   meta.json             when, which version, sizes and checksums (nothing secret)
# Encryption is AES-256-GCM with a key derived from deploy/secrets/master_key: restoring needs that key and nothing else.
# Nothing unencrypted is ever written to disk. The folder only counts as a backup once meta.json exists.
# ---------------------------------------------------------------------------
BACKUP_DIR="backups"
STATUS_DIR="deploy/status"

env_get() { grep -E "^$1=" .env 2>/dev/null | head -1 | cut -d= -f2- | tr -d '\r' || true; }
app_version() { grep -m1 '"version"' package.json 2>/dev/null | sed 's/.*"version": *"\([^"]*\)".*/\1/'; }
json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n\r\t' '   '; }
service_running() { # service_running api
  local id; id="$(dc ps -q "$1" 2>/dev/null | head -1)"
  [[ -n "$id" && "$(docker inspect -f '{{.State.Running}}' "$id" 2>/dev/null)" == true ]]
}

# The tool that encrypts and decrypts lives in the API image (it holds the master key). Works with the API stopped too.
api_cli() { # api_cli seal|open   (stdin -> stdout)
  if service_running api; then dc exec -T api node dist/cli.js "$@"; else dc run --rm --no-deps -T api node dist/cli.js "$@"; fi
}
api_tar_out() { # the uploads volume as a tar stream
  if service_running api; then dc exec -T api tar cf - -C /data/uploads .; else dc run --rm --no-deps -T --entrypoint tar api cf - -C /data/uploads .; fi
}
sha256_of() { sha256sum "$1" | cut -d' ' -f1; }
size_of() { wc -c < "$1" | tr -d ' '; }

write_status() { # write_status ok|failed "message" [dir] [bytes] [seconds] [copyError]
  local scheduled=false
  if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled kenareham-backup.timer >/dev/null 2>&1; then scheduled=true; fi
  mkdir -p "$STATUS_DIR"
  local f="$STATUS_DIR/backup.json"
  # the API container runs as another user and only reads this file
  printf '{"ok":%s,"at":"%s","message":"%s","dir":"%s","bytes":%s,"seconds":%s,"copyError":"%s","scheduled":%s,"keep":%s}\n' \
    "$([[ "$1" == ok ]] && echo true || echo false)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(json_escape "$2")" "$(json_escape "${3:-}")" "${4:-0}" "${5:-0}" "$(json_escape "${6:-}")" "$scheduled" "$(backup_keep)" > "$f.tmp"
  chmod 644 "$f.tmp"; chmod 755 "$STATUS_DIR"
  mv "$f.tmp" "$f"
  write_history 2>/dev/null || true
  if [[ "$1" == ok ]]; then oplog backup INFO finished "dir=${3:-} bytes=${4:-0} seconds=${5:-0}"
  else oplog backup ERROR failed "why=\"$(json_escape "$2")\""; fi
}

# The list of finished backups (newest first) for the admin overview: names, times, sizes. Nothing secret.
write_history() {
  local out="$STATUS_DIR/backups.json" d at app bytes sep=""
  {
    printf '['
    for d in $(complete_backups | head -30); do
      at="$(grep -o '"createdAt":"[^"]*"' "$d/meta.json" | cut -d'"' -f4)"
      app="$(grep -o '"app":"[^"]*"' "$d/meta.json" | cut -d'"' -f4)"
      bytes="$(grep -o '"bytes":[0-9]*' "$d/meta.json" | cut -d: -f2 | awk '{s += $1} END {print s + 0}')"
      printf '%s{"name":"%s","at":"%s","bytes":%s,"app":"%s"}' "$sep" "$(basename "$d")" "$at" "$bytes" "$app"
      sep=","
    done
    printf ']\n'
  } > "$out.tmp"
  chmod 644 "$out.tmp"
  mv "$out.tmp" "$out"
}
backup_keep() { local k; k="$(env_get BACKUP_KEEP)"; [[ "$k" =~ ^[0-9]+$ && "$k" -ge 1 ]] && echo "$k" || echo 14; }

complete_backups() { # newest first
  local d
  # shellcheck disable=SC2012  # our own folder names: no odd characters
  for d in $(ls -1d "$BACKUP_DIR"/kenareham-* 2>/dev/null | sort -r); do
    case "$d" in *.partial|*.broken) continue ;; esac
    [[ -f "$d/meta.json" ]] && echo "$d"
  done
}

# Reads every piece back through the decryption (which checks every byte), and checks that what came out is a gzip file / a tar archive.
verify_backup() { # verify_backup dir [quiet]
  local d="$1" q="${2:-}" f want got
  [[ -f "$d/meta.json" ]] || { echo "No meta.json in $d: not a finished backup." >&2; return 1; }
  for f in database.sql.gz.knb uploads.tar.knb; do
    [[ -f "$d/$f" ]] || { echo "Missing $f in $d." >&2; return 1; }
    want="$(grep -o "\"$f\":{[^}]*}" "$d/meta.json" | grep -o '"sha256":"[0-9a-f]*"' | cut -d'"' -f4)"
    got="$(sha256_of "$d/$f")"
    [[ -z "$want" || "$want" == "$got" ]] || { echo "$f does not match its checksum: the file was changed or damaged after the backup." >&2; return 1; }
  done
  api_cli open < "$d/database.sql.gz.knb" | gzip -t || { echo "database.sql.gz.knb cannot be decrypted (wrong master key, or the file is damaged)." >&2; return 1; }
  api_cli open < "$d/uploads.tar.knb" | tar tf - > /dev/null || { echo "uploads.tar.knb cannot be decrypted (wrong master key, or the file is damaged)." >&2; return 1; }
  [[ "$q" == quiet ]] || ok "$(basename "$d") is complete and readable"
}

backup_run() { # backup_run [--quiet] [--no-verify] [--label NAME]
  local quiet=0 verify=1 label=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --quiet) quiet=1 ;;
      --no-verify) verify=0 ;;
      --label) label="-${2:?--label needs a name}"; shift ;;
      *) die "Unknown option for backup: $1" ;;
    esac
    shift
  done
  say() { [[ "$quiet" == 1 ]] || echo "$*"; }
  service_running postgres || { write_status failed "The database is not running." >/dev/null 2>&1 || true; die "The database is not running: start Kenareham first (./kenareham.sh up)."; }
  [[ -s deploy/secrets/master_key ]] || die "deploy/secrets/master_key is missing: backups are encrypted with it."

  umask 077
  mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
  local ts dir tmp start=$SECONDS
  ts="$(date +%Y%m%d-%H%M%S)"
  dir="$BACKUP_DIR/kenareham-$ts$label"
  tmp="$dir.partial"
  rm -rf "$tmp"; mkdir -p "$tmp"
  local fail=""
  trap 'rm -rf "$tmp"' EXIT

  say "Backing up the database..."
  if ! { dc exec -T postgres pg_dump -U kenareham --no-owner --no-privileges kenareham | gzip -6 | api_cli seal > "$tmp/database.sql.gz.knb"; }; then fail="The database dump failed."; fi
  if [[ -z "$fail" ]]; then
    say "Backing up the uploaded files..."
    if ! { api_tar_out | api_cli seal > "$tmp/uploads.tar.knb"; }; then fail="Reading the uploaded files failed."; fi
  fi
  if [[ -n "$fail" ]]; then
    trap - EXIT; rm -rf "$tmp"
    write_status failed "$fail" >/dev/null 2>&1 || true
    die "$fail Nothing was kept."
  fi
  # ciphertext of an empty dump would still be a few bytes: a database dump is never that small
  [[ "$(size_of "$tmp/database.sql.gz.knb")" -gt 200 ]] || { trap - EXIT; rm -rf "$tmp"; write_status failed "The database dump is empty." >/dev/null 2>&1 || true; die "The database dump is empty: something is wrong with the database. Nothing was kept."; }

  local db_b up_b db_h up_h
  db_b="$(size_of "$tmp/database.sql.gz.knb")"; up_b="$(size_of "$tmp/uploads.tar.knb")"
  db_h="$(sha256_of "$tmp/database.sql.gz.knb")"; up_h="$(sha256_of "$tmp/uploads.tar.knb")"
  printf '{"format":1,"app":"%s","createdAt":"%s","mode":"%s","files":{"database.sql.gz.knb":{"bytes":%s,"sha256":"%s"},"uploads.tar.knb":{"bytes":%s,"sha256":"%s"}}}\n' \
    "$(app_version)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(mode)" "$db_b" "$db_h" "$up_b" "$up_h" > "$tmp/meta.json"
  mv "$tmp" "$dir"
  trap - EXIT

  if [[ "$verify" == 1 ]]; then
    say "Checking that the backup can be read back..."
    if ! verify_backup "$dir" quiet; then
      mv "$dir" "$dir.broken"
      write_status failed "The backup was written but could not be read back." "$(basename "$dir.broken")" >/dev/null 2>&1 || true
      die "The new backup could not be read back and was set aside as $dir.broken. Check the master key and the disk."
    fi
  fi

  # keep the newest N finished backups; folders that never finished are removed after a day
  local keep n=0 d; keep="$(backup_keep)"
  for d in $(complete_backups); do n=$((n + 1)); if (( n > keep )); then rm -rf "$d"; say "Removed old backup $(basename "$d")"; fi; done
  find "$BACKUP_DIR" -maxdepth 1 -name '*.partial' -mmin +1440 -exec rm -rf {} + 2>/dev/null || true

  local copyErr="" dest; dest="$(env_get BACKUP_COPY_TO)"
  if [[ -n "$dest" ]]; then
    say "Copying to $dest ..."
    if ! rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=20" "$dir" "${dest%/}/" >/dev/null 2>&1; then copyErr="Copy to $dest failed."; [[ "$quiet" == 1 ]] || warn "$copyErr"; fi
  fi

  local total=$((db_b + up_b))
  write_status ok "Backup complete." "$(basename "$dir")" "$total" "$((SECONDS - start))" "$copyErr"
  say "${GREEN}✔${RESET} Backup written: $dir ($(du -sh "$dir" | cut -f1), encrypted)"
  if [[ "$quiet" != 1 ]]; then
    echo "  It can only be opened with deploy/secrets/master_key: keep that key safe and OFF this server."
    [[ -n "$dest" ]] || echo "  A backup on the same disk does not survive losing the server: copy it elsewhere (see docs/BACKUPS.md)."
  fi
}

backup_list() {
  local d any=0
  for d in $(complete_backups); do
    any=1
    printf '%s  %s  %s\n' "$(basename "$d")" "$(du -sh "$d" | cut -f1)" "app $(grep -o '"app":"[^"]*"' "$d/meta.json" | cut -d'"' -f4)"
  done
  [[ "$any" == 1 ]] || echo "No backups yet. Make one with: ./kenareham.sh backup"
}

# A real rehearsal: restore the database dump into a scratch database next to the live one, look at it, throw it away.
verify_deep() { # verify_deep dir
  local d="$1" scratch="kenareham_verify" users tables
  service_running postgres || die "The database is not running."
  dc exec -T postgres psql -U kenareham -d postgres -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" -c "CREATE DATABASE $scratch OWNER kenareham" > /dev/null
  if ! { api_cli open < "$d/database.sql.gz.knb" | gunzip | dc exec -T postgres psql -U kenareham -d "$scratch" -v ON_ERROR_STOP=1 --single-transaction -q > /dev/null; }; then
    dc exec -T postgres psql -U kenareham -d postgres -q -c "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" > /dev/null 2>&1 || true
    echo "The database dump could not be restored into a scratch database." >&2; return 1
  fi
  users="$(dc exec -T postgres psql -U kenareham -d "$scratch" -tA -c 'select count(*) from users' | tr -d '\r ')"
  tables="$(dc exec -T postgres psql -U kenareham -d "$scratch" -tA -c "select count(*) from information_schema.tables where table_schema='public'" | tr -d '\r ')"
  dc exec -T postgres psql -U kenareham -d postgres -q -c "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" > /dev/null
  ok "Rehearsal restore worked: $tables tables, $users user(s) in the backup (scratch database removed)."
}

restore_run() { # restore_run dir [--yes] [--no-safety]
  local d="" yes=0 safety=1
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --yes) yes=1 ;;
      --no-safety) safety=0 ;;
      -*) die "Unknown option for restore: $1" ;;
      *) d="$1" ;;
    esac
    shift
  done
  [[ -n "$d" ]] || die "Usage: ./kenareham.sh restore <backup folder> [--yes] [--no-safety]   (see ./kenareham.sh backup-list)"
  [[ -d "$d" ]] || d="$BACKUP_DIR/$d"
  [[ -d "$d" ]] || die "Backup folder not found: $d"
  service_running postgres || die "The database is not running: start Kenareham first (./kenareham.sh up)."

  echo "Checking the backup before touching anything..."
  verify_backup "$d" || die "This backup cannot be used. Nothing was changed."
  local bver cur; bver="$(grep -o '"app":"[^"]*"' "$d/meta.json" | cut -d'"' -f4)"; cur="$(app_version)"
  if [[ -n "$bver" && -n "$cur" && "$(printf '%s\n%s\n' "$bver" "$cur" | sort -V | tail -1)" != "$cur" ]]; then
    die "This backup was made by a newer Kenareham ($bver) than the one installed ($cur). Update first, then restore."
  fi

  if [[ "$yes" != 1 ]]; then
    echo
    echo "${BOLD}This REPLACES everything on this server${RESET} (all messages, accounts, servers and uploaded files) with the state of:"
    echo "  $(basename "$d")  (made $(grep -o '"createdAt":"[^"]*"' "$d/meta.json" | cut -d'"' -f4), version ${bver:-?})"
    echo "Everybody will be signed out. Anything written after that backup is lost."
    local typed; read -rp "Type RESTORE to continue: " typed
    [[ "$typed" == RESTORE ]] || die "Cancelled. Nothing was changed."
  fi

  if [[ "$safety" == 1 ]]; then
    echo "Saving the current state first (so this can be undone)..."
    backup_run --quiet --label before-restore || warn "Could not make the safety backup; continuing because you asked to restore."
  fi

  echo "Stopping the API..."
  dc stop api > /dev/null
  echo "Restoring the database..."
  dc exec -T postgres psql -U kenareham -d postgres -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS kenareham WITH (FORCE)" -c "CREATE DATABASE kenareham OWNER kenareham" > /dev/null \
    || die "Could not recreate the database. The API is stopped; start it again with ./kenareham.sh up (the old data is still there if this step failed early)."
  { api_cli open < "$d/database.sql.gz.knb" | gunzip | dc exec -T postgres psql -U kenareham -d kenareham -v ON_ERROR_STOP=1 --single-transaction -q > /dev/null; } \
    || die "Loading the database failed half way. Restore the safety backup (./kenareham.sh backup-list, newest ...-before-restore) or try again."
  echo "Restoring the uploaded files..."
  { api_cli open < "$d/uploads.tar.knb" | dc run --rm --no-deps -T --entrypoint sh api -c 'find /data/uploads -mindepth 1 -delete && tar xf - -C /data/uploads' > /dev/null; } \
    || die "Restoring the uploaded files failed. The database is restored; run the restore again."
  echo "Signing everybody out and starting the API..."
  # shellcheck disable=SC2016  # the $(...) must run inside the container
  dc exec -T redis sh -c 'redis-cli --no-auth-warning -a "$(cat /run/secrets/redis_password)" FLUSHALL' > /dev/null 2>&1 || warn "Could not clear the sessions in Redis (people may need to sign in again)."
  dc up -d api > /dev/null
  local st="" id
  for _ in $(seq 1 40); do
    id="$(dc ps -q api | head -1)"; st="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
    [[ "$st" == healthy ]] && break
    sleep 3
  done
  [[ "$st" == healthy ]] || { dc logs --tail 30 api || true; die "The API did not become healthy after the restore. Run ./kenareham.sh diagnose."; }
  ok "Restored $(basename "$d"). The API is healthy; everybody has to sign in again."
}

backup_schedule() { # backup_schedule on [HH:MM] | off | status
  command -v systemctl >/dev/null 2>&1 || die "systemd is not available here: run './kenareham.sh backup --quiet' from cron yourself (see docs/BACKUPS.md)."
  case "${1:-status}" in
    on)
      [[ "${EUID:-$(id -u)}" -eq 0 ]] || exec sudo -E bash "$SELF" backup-schedule "$@"
      local at="${2:-03:15}"
      [[ "$at" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || die "Time must look like 03:15"
      cat > /etc/systemd/system/kenareham-backup.service <<EOF
[Unit]
Description=Kenareham backup
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$PWD
ExecStart=$PWD/kenareham.sh backup --quiet
Nice=10
IOSchedulingClass=idle
EOF
      cat > /etc/systemd/system/kenareham-backup.timer <<EOF
[Unit]
Description=Kenareham daily backup

[Timer]
OnCalendar=*-*-* $at:00
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
EOF
      systemctl daemon-reload
      systemctl enable --now kenareham-backup.timer > /dev/null
      ok "A backup will run every day at about $at (and as soon as possible if the server was off then). Keeps the newest $(backup_keep)."
      write_status ok "Backups are scheduled." "" 0 0 >/dev/null 2>&1 || true
      ;;
    off)
      [[ "${EUID:-$(id -u)}" -eq 0 ]] || exec sudo -E bash "$SELF" backup-schedule off
      systemctl disable --now kenareham-backup.timer > /dev/null 2>&1 || true
      rm -f /etc/systemd/system/kenareham-backup.service /etc/systemd/system/kenareham-backup.timer
      systemctl daemon-reload
      warn "Automatic backups are off."
      ;;
    status)
      if systemctl is-enabled kenareham-backup.timer > /dev/null 2>&1; then
        ok "Automatic backups are on."; systemctl list-timers kenareham-backup.timer --no-pager 2>/dev/null | head -3
      else warn "Automatic backups are OFF. Turn them on with: ./kenareham.sh backup-schedule on"; fi
      ;;
    *) die "Usage: ./kenareham.sh backup-schedule on [HH:MM] | off | status" ;;
  esac
}
log_cmd() { # log | log KIND [N] [--problems] | log find TEXT | log follow KIND
  local sub="${1:-list}" k f size lines problems
  case "$sub" in
    list)
      echo "Log files in $LOG_HOST_DIR (newest events at the end of each file; older ones in <kind>.log.1, .2 ...):"
      printf '  %-9s %7s %9s  %s\n' KIND SIZE PROBLEMS WHAT
      for k in $LOG_KINDS; do
        f="$LOG_HOST_DIR/$k.log"
        if [[ -f "$f" ]]; then
          size="$(du -h "$f" | cut -f1)"
          problems="$(grep -cE ' (WARN|ERROR) ' "$f" || true)"
          printf '  %-9s %7s %9s  %s\n' "$k" "$size" "$problems" "$(log_desc "$k")"
        else
          printf '  %-9s %7s %9s  %s\n' "$k" "-" "-" "$(log_desc "$k")"
        fi
      done
      echo
      echo "Read one:   ./kenareham.sh log error 100        Only problems:  ./kenareham.sh log http 100 --problems"
      echo "Search all: ./kenareham.sh log find <text>      Live:           ./kenareham.sh log follow voice"
      echo "Everything for a bug report in one block: ./kenareham.sh report"
      ;;
    find)
      local needle="${2:-}"
      [[ -n "$needle" ]] || die "Usage: ./kenareham.sh log find <text>   (for example the reference shown with an error, such as 3fa9c01b)"
      lines="$(cat "$LOG_HOST_DIR"/*.log "$LOG_HOST_DIR"/*.log.[0-9]* 2>/dev/null | grep -F -- "$needle" | sort || true)"
      if [[ -z "$lines" ]]; then echo "Nothing in the logs mentions '$needle' (older lines may have been rotated away)."; else echo "$lines"; fi
      ;;
    follow)
      k="${2:-}"
      valid_kind "$k" || die "Usage: ./kenareham.sh log follow <kind>   (kinds: $LOG_KINDS)"
      mkdir -p "$LOG_HOST_DIR"; touch "$LOG_HOST_DIR/$k.log" 2>/dev/null || true
      exec tail -n 20 -F "$LOG_HOST_DIR/$k.log"
      ;;
    *)
      k="$sub"
      valid_kind "$k" || die "Unknown log '$k'. Kinds: $LOG_KINDS   (./kenareham.sh log lists them)"
      local n=50 only=0 a
      for a in "${@:2}"; do
        case "$a" in
          --problems) only=1 ;;
          ''|*[!0-9]*) die "Usage: ./kenareham.sh log $k [N] [--problems]" ;;
          *) n="$a" ;;
        esac
      done
      f="$LOG_HOST_DIR/$k.log"
      if [[ ! -s "$f" && ! -s "$f.1" ]]; then echo "Nothing has been logged to the $k log yet."; return 0; fi
      if [[ "$only" == 1 ]]; then
        read_log "$k" | { grep -E ' (WARN|ERROR) ' || true; } | tail -n "$n"
      else
        read_log "$k" | tail -n "$n"
      fi
      ;;
  esac
  return 0
}

# Hides what must not leave the server when a report is pasted somewhere: the end of every IP address, e-mail addresses,
# long token-like strings, secret-looking values and the one-time setup token. (The logs themselves never hold passwords,
# keys or message text; this is a second net.)
redact() {
  sed -E \
    -e 's/\b([0-9]{1,3})\.([0-9]{1,3})\.[0-9]{1,3}\.[0-9]{1,3}\b/\1.\2.x.x/g' \
    -e 's/\b([0-9a-fA-F]{1,4}:){4,7}[0-9a-fA-F]{1,4}\b/[ipv6]/g' \
    -e 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/[email]/g' \
    -e 's/[A-Za-z0-9_-]{40,}/[token]/g' \
    -e 's/((password|passwd|secret|token|cookie|authorization|api[_-]?key)=)[^ ]+/\1[hidden]/Ig' \
  | awk 'hide && NF { print "    [setup token hidden]"; hide = 0; next } /one-time token/ { hide = 1 } { print }'
}

report_log() { # report_log KIND LINES
  local f="$LOG_HOST_DIR/$1.log"
  echo
  echo "===== $1.log (last $2 lines) ====="
  if [[ -s "$f" || -s "$f.1" ]]; then read_log "$1" | tail -n "$2" | cut -c1-700; else echo "(nothing logged)"; fi
  return 0
}

report_body() { # report_body LINES
  local n="$1" k f e w since total=0 id
  since="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%S 2>/dev/null || echo 0000)"
  echo "KENAREHAM REPORT  $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "No passwords, keys, tokens or message text are in this report. IP addresses are shortened (a.b.x.x)."
  echo
  echo "===== Summary ====="
  echo "version:  $(app_version)     mode: $(mode)     domain: $(domain)"
  # shellcheck source=/dev/null
  echo "host:     $(uname -sr)  /  $( (. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-unknown}") || echo unknown)"
  echo "uptime:   $(uptime -p 2>/dev/null || echo unknown)"
  echo "docker:   $(docker --version 2>/dev/null || echo unknown)  /  compose $(docker compose version --short 2>/dev/null || echo unknown)"
  echo "memory:   $(free -m 2>/dev/null | awk 'NR==2 {printf "%s MB total, %s MB available", $2, $7}')"
  echo "disk:     $(df -h . | awk 'NR==2 {printf "%s free of %s (%s used)", $4, $2, $5}')"
  echo "settings: LOG_LEVEL=$(env_get LOG_LEVEL) BACKUP_KEEP=$(env_get BACKUP_KEEP) TLS=$(env_get KENAREHAM_TLS) GLOBAL_RATE_PER_MIN=$(env_get GLOBAL_RATE_PER_MIN)"
  for id in postgres redis api caddy livekit; do
    local cid h
    cid="$(dc ps -q "$id" 2>/dev/null | head -1)"
    if [[ -z "$cid" ]]; then echo "service:  $id NOT RUNNING"; continue; fi
    h="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}  restarts={{.RestartCount}}  started={{.State.StartedAt}}' "$cid" 2>/dev/null || echo unknown)"
    echo "service:  $id $h"
  done
  echo "last 24 hours in the logs:"
  for k in $LOG_KINDS; do
    e="$(count_recent "$k" ERROR)"; w="$(count_recent "$k" WARN)"
    if (( e + w > 0 )); then printf '  %-9s %4d error(s) %4d warning(s)\n' "$k" "$e" "$w"; total=$((total + e + w)); fi
  done
  if (( total == 0 )); then echo "  nothing"; fi

  echo
  echo "===== Doctor ====="
  "$SELF" doctor 2>&1 | sed 's/\x1b\[[0-9;]*m//g' || true

  echo
  echo "===== Warnings and errors from all logs, last 24 hours (oldest first) ====="
  for k in $LOG_KINDS; do
    f="$LOG_HOST_DIR/$k.log"
    if [[ -f "$f" ]]; then read_log "$k" | awk -v s="$since" '$1 >= s && ($2 == "ERROR" || $2 == "WARN")'; fi
  done | sort | tail -n 80 | cut -c1-700

  report_log error "$n"
  report_log security "$n"
  report_log auth "$n"
  report_log client "$n"
  report_log voice "$n"
  report_log realtime "$n"
  report_log push 30
  report_log files 30
  report_log jobs 20
  report_log app 40
  report_log admin 20
  report_log backup 20
  report_log ops 20
  echo
  echo "===== http.log (problems: errors, slow, rate limited; then the latest requests) ====="
  if [[ -s "$LOG_HOST_DIR/http.log" ]]; then
    { read_log http | { grep -E ' (WARN|ERROR) ' || true; } | tail -n 30
      echo "--- latest requests ---"
      tail -n 25 "$LOG_HOST_DIR/http.log"; } | cut -c1-500
  else echo "(nothing logged)"; fi

  for k in api caddy postgres redis livekit; do
    echo
    echo "===== container log: $k (last 40 lines) ====="
    dc logs --no-log-prefix --tail 40 "$k" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | cut -c1-500 || true
  done

  echo
  echo "===== setup log (/var/log/kenareham-setup.log, last 40 lines) ====="
  if [[ -r /var/log/kenareham-setup.log ]]; then tail -n 40 /var/log/kenareham-setup.log | sed 's/\x1b\[[0-9;]*m//g' | cut -c1-500; else echo "(not found)"; fi
  echo
  echo "===== last backup (deploy/status/backup.json) ====="
  if [[ -r "$STATUS_DIR/backup.json" ]]; then cat "$STATUS_DIR/backup.json"; else echo "(no backup recorded)"; fi
  echo
  echo "===== end of report ====="
  return 0
}

report_run() { # report_run [--lines N] [--no-save]
  local n=60 save=1
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --lines) n="${2:?--lines needs a number}"; shift ;;
      --no-save) save=0 ;;
      *) die "Unknown option for report: $1" ;;
    esac
    shift
  done
  [[ "$n" =~ ^[0-9]+$ ]] || die "--lines needs a number"
  oplog ops INFO report_requested "lines=$n"
  if [[ "$save" == 1 ]]; then
    local out
    mkdir -p reports
    out="reports/kenareham-report-$(date -u +%Y%m%d-%H%M%S).txt"
    echo "Collecting the report (takes about half a minute); it is also saved as $out" >&2
    ( umask 077; report_body "$n" 2>&1 | redact > "$out" )
    if [[ -n "${SUDO_USER:-}" ]]; then chown "$SUDO_USER" reports "$out" 2>/dev/null || true; fi
    cat "$out"
    echo >&2
    echo "Copy everything above and send it, or send the file $out." >&2
    # keep the folder tidy: the newest 10 reports
    # shellcheck disable=SC2012
    ls -1t reports/kenareham-report-*.txt 2>/dev/null | tail -n +11 | while read -r old; do rm -f "$old"; done
  else
    report_body "$n" 2>&1 | redact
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
  npm-mirror)
    # Where the build downloads the app's packages (helps when registry.npmjs.org is slow or blocked from this server).
    [[ -f .env ]] || die ".env missing: run ./setup-server.sh first."
    case "${1:-status}" in
      off)
        sed -i '/^NPM_REGISTRY=/d' .env
        ok "The build downloads from https://registry.npmjs.org again. Run ./kenareham.sh update to use it."
        ;;
      status)
        cur="$(env_get NPM_REGISTRY)"
        echo "Packages are downloaded from: ${cur:-https://registry.npmjs.org (default)}"
        ;;
      http://*|https://*)
        url="${1%/}"
        [[ "$url" =~ ^https?://[A-Za-z0-9._:/-]+$ ]] || die "That does not look like a plain web address: $1"
        echo "Testing $url ..."
        if curl -fsS --max-time 20 -o /dev/null "$url/fast-uri"; then ok "The mirror answers."; else warn "The mirror did not answer for a test package within 20 s; it is saved anyway."; fi
        if grep -qE '^NPM_REGISTRY=' .env; then sed -i "s|^NPM_REGISTRY=.*|NPM_REGISTRY=$url|" .env; else printf 'NPM_REGISTRY=%s\n' "$url" >> .env; fi
        ok "Saved. Run ./kenareham.sh update to build with it. Use only a mirror you trust: it supplies the code that runs on your server."
        ;;
      *) die "Usage: ./kenareham.sh npm-mirror <https://mirror-address>|off|status" ;;
    esac
    ;;

  backup)
    backup_run "$@"
    ;;

  backup-db)
    warn "'backup-db' is now './kenareham.sh backup' (database and uploaded files, encrypted)."
    backup_run "$@"
    ;;

  backup-list)
    backup_list
    ;;

  backup-verify)
    target=""; deep=0
    for a in "$@"; do case "$a" in --deep) deep=1 ;; *) target="$a" ;; esac; done
    if [[ -z "$target" || "$target" == latest ]]; then target="$(complete_backups | head -1)"; fi
    [[ -n "$target" ]] || die "No backups to check. Make one with: ./kenareham.sh backup"
    [[ -d "$target" ]] || target="$BACKUP_DIR/$target"
    verify_backup "$target" || exit 1
    if [[ "$deep" == 1 ]]; then verify_deep "$target" || exit 1; fi
    ;;

  restore)
    restore_run "$@"
    ;;

  backup-schedule)
    backup_schedule "$@"
    ;;

  update)
    oplog ops INFO update_started "from=$(app_version)"
    # An update never starts without a way back: an encrypted backup comes first (skip only with --no-backup).
    if [[ " $* " != *" --no-backup "* ]]; then
      if service_running postgres; then
        echo "Taking a backup first..."
        "$SELF" backup || { read -rp "The backup FAILED. Update anyway? [y/N] " a; [[ "$a" =~ ^[Yy] ]] || { echo "Cancelled."; exit 1; }; }
      else
        warn "The database is not running, so no backup was taken."
      fi
    fi
    if [[ -d .git ]]; then
      read -rp "Pull the latest code and rebuild? [y/N] " a
      [[ "$a" =~ ^[Yy] ]] || { echo "Cancelled."; exit 0; }
      git pull --ff-only
    else
      warn "This folder is not a git checkout: rebuilding from the files that are here."
    fi
    # derived configuration (the LiveKit file) follows the new version; secrets and .env are never touched
    bash ./install.sh --if-missing > /dev/null
    # the build downloads the app's packages: find out in seconds (not after minutes of timeouts) whether that can work
    reg="$(env_get NPM_REGISTRY)"; reg="${reg:-https://registry.npmjs.org}"
    if ! curl -fsS --max-time 20 -o /dev/null "${reg%/}/pnpm"; then
      warn "The npm registry ($reg) did not answer within 20 seconds. The build downloads the app's packages from it and would most likely fail."
      echo "  Use an npm mirror you trust:  ./kenareham.sh npm-mirror <url>   then run ./kenareham.sh update again."
      if [[ -t 0 ]]; then read -rp "Build anyway? [y/N] " a; [[ "$a" =~ ^[Yy] ]] || die "Update stopped before the build. The running site was not changed."; fi
    fi
    if ! dc up -d --build; then
      oplog ops ERROR update_failed "version=$(app_version) step=build"
      warn "The build failed. The running site was not changed (it still runs the previous version)."
      echo "If the lines above show ERR_SOCKET_TIMEOUT, ETIMEDOUT or ERR_PNPM_FETCH, the server could not download the app's packages:"
      echo "  - run ./kenareham.sh update again (packages that arrived are kept, so each attempt gets further), or"
      echo "  - use an npm mirror you trust: ./kenareham.sh npm-mirror <url>   (now: $(env_get NPM_REGISTRY || true))"
      die "Update stopped at the build."
    fi
    echo "Waiting for the API to become healthy..."
    st=""
    for _ in $(seq 1 40); do
      id="$(dc ps -q api | head -1)"; st="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || true)"
      [[ "$st" == healthy ]] && break
      sleep 3
    done
    docker image prune -f > /dev/null
    if [[ "$st" == healthy ]]; then
      oplog ops INFO update_finished "version=$(app_version) healthy=yes"
      ok "Updated and healthy ($(app_version))."
      echo "If something is wrong: ./kenareham.sh diagnose. To go back: restore the backup taken above (./kenareham.sh backup-list, ./kenareham.sh restore <folder>) and use the previous version of the files."
    else
      oplog ops ERROR update_failed "version=$(app_version) api=$st"
      dc logs --tail 30 api || true
      "$SELF" diagnose || true
      die "The API is not healthy after the update. The backup taken before it is in ./backups (./kenareham.sh backup-list)."
    fi
    ;;

  ca)
    [[ "$(mode)" == lan ]] || warn "This server is not in LAN mode: browsers already trust public certificates."
    id="$(dc ps -q caddy | head -1)"
    [[ -n "$id" ]] || die "Caddy is not running."
    docker cp "$id:/data/caddy/pki/authorities/local/root.crt" ./kenareham-root-ca.crt
    ok "Wrote kenareham-root-ca.crt. Install it as a trusted root certificate on every device (browsers need it for https://$(domain))."
    ;;

  log)
    log_cmd "$@"
    ;;

  report)
    report_run "$@"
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
    # Logs: can the API write them, are they sane, did anything unexpected happen lately?
    if service_running api; then
      if dc exec -T api sh -c 'test -w /var/log/kenareham' >/dev/null 2>&1; then ok "the API can write its log files ($LOG_HOST_DIR)"
      else bad "the API cannot write its log files: sudo chown -R 1000:1000 $LOG_HOST_DIR   then ./kenareham.sh restart api"; fi
    fi
    if [[ -s "$LOG_HOST_DIR/app.log" ]]; then
      log_mb="$(du -sm "$LOG_HOST_DIR" 2>/dev/null | cut -f1)"
      (( ${log_mb:-0} < 500 )) && ok "log files: ${log_mb:-0} MB (./kenareham.sh log)" || warn "the log files use ${log_mb} MB: lower LOG_MAX_MB or LOG_KEEP in .env"
      recent_errors="$(count_recent error ERROR)"
      (( recent_errors == 0 )) && ok "no unexpected errors in the last 24 hours" || warn "$recent_errors unexpected error(s) in the last 24 hours: ./kenareham.sh log error"
    else
      warn "$LOG_HOST_DIR/app.log is empty: the API has not written a log file yet (just started, or the folder is not writable)"
    fi
    # Backups: is there a recent one, did the last one work, is the daily timer on?
    if [[ -f "$STATUS_DIR/backup.json" ]]; then
      age_h=$(( ($(date +%s) - $(stat -c %Y "$STATUS_DIR/backup.json")) / 3600 ))
      if grep -q '"ok":true' "$STATUS_DIR/backup.json"; then
        (( age_h <= 36 )) && ok "last backup ran $age_h hour(s) ago" || warn "the last backup is $age_h hours old: is the daily timer running? (./kenareham.sh backup-schedule status)"
      else
        bad "the last backup FAILED: run ./kenareham.sh backup to see why"
      fi
      grep -q '"scheduled":true' "$STATUS_DIR/backup.json" || warn "daily backups are off: ./kenareham.sh backup-schedule on"
    else
      warn "no backup has been made yet: ./kenareham.sh backup, then ./kenareham.sh backup-schedule on"
    fi
    free_gb=$(df -P . | awk 'NR==2 {printf "%d", $4/1024/1024}')
    (( free_gb >= 5 )) && ok "${free_gb} GB free disk" || bad "only ${free_gb} GB free disk"
    if command -v ufw >/dev/null 2>&1; then
      ufw status 2>/dev/null | grep -q "Status: active" && ok "firewall (ufw) active" || warn "ufw is installed but not active"
    fi
    for p in 5432 6379 3000; do
      if command -v ss >/dev/null 2>&1 && ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(^|[^0-9])0\.0\.0\.0:$p$|\[::\]:$p$|\*:$p$"; then bad "port $p is listening on all interfaces (it should stay internal)"; fi
    done
    echo
    oplog ops "$([[ "$PROBLEMS" == 0 ]] && echo INFO || echo WARN)" doctor "problems=$PROBLEMS"
    if (( PROBLEMS == 0 )); then ok "No problems found."; else printf '%s%d problem(s) found.%s\n' "$RED" "$PROBLEMS" "$RESET"; exit 1; fi
    ;;

  *)
    die "Unknown command '$cmd'. Try: ./kenareham.sh help"
    ;;
esac
