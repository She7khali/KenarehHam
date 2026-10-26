#!/usr/bin/env bash
# =============================================================================
# Kenareham server setup
#
# Run this once on a fresh Linux server (Ubuntu or Debian recommended). It:
#   1. checks the machine (RAM, disk, free ports, internet)
#   2. installs Docker Engine + the Compose plugin (official Docker repository)
#   3. rotates Docker logs so the disk never fills up
#   4. secures the host: firewall (ufw/firewalld), fail2ban for SSH, automatic security updates
#   5. generates all secrets and the configuration (./install.sh)
#   6. builds and starts Kenareham, waits until it is healthy, and prints your one-time setup token
#
# It is safe to run again: finished steps are skipped and existing secrets are never replaced.
#
# Usage:
#   sudo ./setup-server.sh                                   # interactive
#   sudo ./setup-server.sh --domain chat.example.com --yes   # unattended, public server
#   sudo ./setup-server.sh --mode lan --domain 192.168.1.10 --yes
#   ./setup-server.sh --dry-run --domain chat.example.com    # show what would happen, change nothing
#
# Options:
#   --domain NAME        public domain (public mode) or hostname/IP clients use (lan mode)
#   --mode public|lan    public = Let's Encrypt HTTPS (default when --domain is a name);
#                        lan    = no public domain, internal certificate authority
#   --node-ip IP         address clients use to reach voice/video (lan mode: detected if omitted; public mode: only needed when
#                        this server cannot reach a STUN server to learn its own public address, see docs/INSTALL.md)
#   --ssh-port PORT      SSH port to keep open in the firewall (detected if omitted)
#   -y, --yes            do not ask questions; accept the defaults
#   --skip-docker        do not install Docker (it must already be installed)
#   --skip-firewall      do not touch the firewall
#   --skip-fail2ban      do not install fail2ban
#   --skip-auto-updates  do not enable automatic security updates
#   --skip-dns-check     do not compare the domain's DNS with this server's public IP
#   --skip-network-check do not test that Docker Hub, the npm registry and the certificate authority can be reached
#   --no-start           configure only; do not build or start the containers
#   --fresh              ERASE an earlier installation's data (database, files) and start clean
#   --master-key-file F  moving to a new server: use the master key saved from the old one (so old backups can be restored)
#   --skip-backups       do not turn on the daily encrypted backup
#   --dry-run            print every command instead of running it
#   -h, --help           show this help
# =============================================================================
# shellcheck disable=SC2015  # "cmd && ok || bad": ok/bad only print, so they cannot fail
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
cd "$SCRIPT_DIR"

# ---------- options ----------------------------------------------------------
ORIGINAL_ARGS=("$@")
DOMAIN=""
MODE=""
NODE_IP=""
SSH_PORT=""
ASSUME_YES=0
DRY_RUN=0
DO_DOCKER=1
DO_FIREWALL=1
DO_FAIL2BAN=1
DO_AUTO_UPDATES=1
DO_DNS_CHECK=1
DO_NETWORK_CHECK=1
DO_START=1
DO_FRESH=0
DO_BACKUPS=1
MASTER_KEY_FILE=""

usage() { sed -n '2,/^# ====.*$/p' "$SELF" | sed '1d;$d' | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a value}"; shift 2 ;;
    --mode) MODE="${2:?--mode needs a value}"; shift 2 ;;
    --node-ip) NODE_IP="${2:?--node-ip needs a value}"; shift 2 ;;
    --ssh-port) SSH_PORT="${2:?--ssh-port needs a value}"; shift 2 ;;
    -y|--yes) ASSUME_YES=1; shift ;;
    --skip-docker) DO_DOCKER=0; shift ;;
    --skip-firewall) DO_FIREWALL=0; shift ;;
    --skip-fail2ban) DO_FAIL2BAN=0; shift ;;
    --skip-auto-updates) DO_AUTO_UPDATES=0; shift ;;
    --skip-dns-check) DO_DNS_CHECK=0; shift ;;
    --skip-network-check) DO_NETWORK_CHECK=0; shift ;;
    --no-start) DO_START=0; shift ;;
    --fresh) DO_FRESH=1; shift ;;
    --master-key-file) MASTER_KEY_FILE="${2:?--master-key-file needs a value}"; shift 2 ;;
    --skip-backups) DO_BACKUPS=0; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done

# ---------- output helpers ---------------------------------------------------
if [[ -t 1 ]]; then
  BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; GOLD=$'\033[38;5;178m'; RESET=$'\033[0m'
else
  BOLD=""; DIM=""; RED=""; GREEN=""; YELLOW=""; GOLD=""; RESET=""
fi
STEP=0
step() { STEP=$((STEP + 1)); printf '\n%s== %s. %s ==%s\n' "$GOLD$BOLD" "$STEP" "$*" "$RESET"; }
info() { printf '   %s\n' "$*"; }
ok()   { printf '   %s✔%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '   %s! %s%s\n' "$YELLOW" "$*" "$RESET" >&2; }
die()  { printf '\n%sERROR:%s %s\n' "$RED$BOLD" "$RESET" "$*" >&2; exit 1; }

# Run a command, or only print it in --dry-run mode.
run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '   %s[dry-run]%s' "$DIM" "$RESET"
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

# Write stdin to a file (dry-run: show the path and content).
write_file() {
  local path="$1" mode="${2:-644}"
  local content; content="$(cat)"
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '   %s[dry-run]%s write %s (mode %s):\n' "$DIM" "$RESET" "$path" "$mode"
    printf '%s\n' "$content" | sed 's/^/        | /'
  else
    mkdir -p "$(dirname "$path")"
    printf '%s\n' "$content" > "$path"
    chmod "$mode" "$path"
  fi
}

confirm() { # confirm "question" [default y|n]
  local q="$1" def="${2:-y}" ans
  [[ "$ASSUME_YES" == 1 ]] && return 0
  [[ -t 0 ]] || return 0
  local hint="[Y/n]"; [[ "$def" == n ]] && hint="[y/N]"
  read -rp "   $q $hint " ans
  ans="${ans:-$def}"
  [[ "$ans" =~ ^[Yy] ]]
}

# ---------- root ---------------------------------------------------------------
require_root() {
  if [[ "$DRY_RUN" == 1 || "${KN_SKIP_ROOT:-}" == 1 || "${EUID:-$(id -u)}" -eq 0 ]]; then return; fi
  command -v sudo >/dev/null || die "Run this script as root (sudo is not installed)."
  info "Root access is needed; re-running with sudo..."
  exec sudo -E bash "$SELF" "${ORIGINAL_ARGS[@]}"
}

# ---------- environment detection ---------------------------------------------
OS_ID=""; OS_LIKE=""; OS_CODENAME=""; OS_PRETTY=""; PKG=""; FAMILY=""

detect_os() {
  local f="${KN_OS_RELEASE:-/etc/os-release}"
  [[ -r "$f" ]] || die "Cannot read $f: this does not look like a Linux server."
  # shellcheck disable=SC1090
  . "$f"
  OS_ID="${ID:-unknown}"; OS_LIKE="${ID_LIKE:-}"; OS_PRETTY="${PRETTY_NAME:-$OS_ID}"
  OS_CODENAME="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
  case " $OS_ID $OS_LIKE " in
    *" ubuntu "*) FAMILY=ubuntu ;;
    *" debian "*) FAMILY=debian ;;
    *" rhel "*|*" fedora "*|*" centos "*) FAMILY=rhel ;;
    *) FAMILY=other ;;
  esac
  if command -v apt-get >/dev/null 2>&1; then PKG=apt
  elif command -v dnf >/dev/null 2>&1; then PKG=dnf
  elif command -v yum >/dev/null 2>&1; then PKG=yum
  else PKG=none; fi
  PKG="${KN_PKG:-$PKG}" # test hook
}

# A fresh Ubuntu/Debian installs updates in the background for the first minutes and holds the package lock; wait for it
# (and say so) instead of failing. apt itself also waits up to 10 minutes (DPkg::Lock::Timeout).
APT_WAITED=0
APT_UPDATED=0
# A fresh cloud image can ship without package lists: "Unable to locate package". Refresh them once, before the first install.
apt_update_once() {
  [[ "$PKG" == apt && "$APT_UPDATED" == 0 ]] || return 0
  APT_UPDATED=1
  run apt-get -o DPkg::Lock::Timeout=600 update || warn "apt-get update failed: continuing with the package lists that are here."
}

wait_for_package_lock() {
  [[ "$PKG" == apt && "$DRY_RUN" != 1 && "$APT_WAITED" == 0 ]] || return 0
  APT_WAITED=1
  command -v fuser >/dev/null 2>&1 || return 0
  local lock deadline=$((SECONDS + 600)) told=0
  for lock in /var/lib/dpkg/lock-frontend /var/lib/apt/lists/lock; do
    while [[ -e "$lock" ]] && fuser "$lock" >/dev/null 2>&1; do
      if (( told == 0 )); then info "Waiting for the system's automatic updates to finish (they hold the package lock; usually a few minutes)..."; told=1; fi
      (( SECONDS < deadline )) || die "The package manager is still locked after 10 minutes. Run 'sudo systemctl stop unattended-upgrades' (or reboot) and run this script again."
      sleep 5
    done
  done
  return 0
}

pkg_install() {
  wait_for_package_lock
  apt_update_once
  case "$PKG" in
    apt) run env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a apt-get -o DPkg::Lock::Timeout=600 install -y --no-install-recommends "$@" ;;
    dnf) run dnf install -y "$@" ;;
    yum) run yum install -y "$@" ;;
    *) die "No supported package manager found; install these yourself: $*" ;;
  esac
}

primary_ip() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true
}

public_ip() {
  curl -fsS --max-time 6 https://api.ipify.org 2>/dev/null || curl -fsS --max-time 6 https://ifconfig.me 2>/dev/null || true
}

port_in_use() { # port_in_use 443 [udp]
  command -v ss >/dev/null 2>&1 || return 1
  local flags=-ltnH; [[ "${2:-tcp}" == udp ]] && flags=-lunH
  ss "$flags" 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1$"
}

# Accept what people paste from a browser ("https://Chat.Example.com/") and reduce it to the host name.
clean_host() {
  local h="$1"
  h="${h#http://}"; h="${h#https://}"; h="${h%%/*}"; h="${h%.}"
  printf '%s' "$h" | tr '[:upper:]' '[:lower:]'
}

# A value copied from instructions ("VM_IP", "<your-domain>") is not an address. Checked before anything is installed.
validate_host_input() {
  if [[ -z "$DOMAIN" ]]; then check_key_file; return 0; fi
  DOMAIN="$(clean_host "$DOMAIN")"
  if [[ "$DOMAIN" == *"<"* || "$DOMAIN" == *">"* || "$DOMAIN" == *"_"* || "$DOMAIN" == *" "* || "$DOMAIN" =~ ^(your|my|vm|server)[-.]?(domain|ip|server|address|host)([-.]|$) || "$DOMAIN" =~ ^(ip|domain|address|host)$ ]]; then
    die "'$DOMAIN' looks like a placeholder from the instructions, not a real address. Use the server's actual IP (for example 192.168.1.10) or domain name (for example chat.example.com)."
  fi
  [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "'$DOMAIN' is not a valid host name or IP address."
  if [[ -n "$NODE_IP" ]] && ! valid_ipv4 "$NODE_IP"; then die "--node-ip '$NODE_IP' is not an IPv4 address."; fi
  if [[ -n "$SSH_PORT" && ! "$SSH_PORT" =~ ^[0-9]+$ ]]; then die "--ssh-port '$SSH_PORT' is not a number."; fi
  check_key_file
  return 0
}

check_key_file() {
  [[ -n "$MASTER_KEY_FILE" ]] || return 0
  [[ -r "$MASTER_KEY_FILE" ]] || die "Cannot read --master-key-file '$MASTER_KEY_FILE'."
  [[ "$(tr -d '[:space:]' < "$MASTER_KEY_FILE")" =~ ^[0-9a-fA-F]{64}$ ]] || die "--master-key-file must hold exactly 64 hex characters (the saved deploy/secrets/master_key)."
}

# Is Kenareham's own stack running here? (Then its ports are not a conflict.)
own_stack_running() {
  command -v docker >/dev/null 2>&1 && [[ -n "$(docker compose ps -q caddy 2>/dev/null)" ]]
}

# Data volumes from an earlier installation of this folder, when this folder has no secrets for them.
leftover_volume() {
  command -v docker >/dev/null 2>&1 || return 1
  [[ -f deploy/secrets/db_password && -f deploy/secrets/master_key ]] && return 1
  local project vol
  project="$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  for vol in "${COMPOSE_PROJECT_NAME:-$project}_pg_data" kenareham_pg_data; do
    if docker volume inspect "$vol" >/dev/null 2>&1; then echo "$vol"; return 0; fi
  done
  return 1
}

# ---------- 1. preflight -------------------------------------------------------
preflight() {
  step "Checking this machine"
  detect_os
  info "System: $OS_PRETTY ($FAMILY family, package manager: $PKG)"

  case "$(uname -m)" in
    x86_64|aarch64|arm64) ok "CPU architecture $(uname -m)" ;;
    *) warn "Unusual CPU architecture $(uname -m): Docker images may not exist for it." ;;
  esac

  if [[ -r /proc/meminfo ]]; then
    local mem_mb; mem_mb=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)
    if   (( mem_mb < 1500 )); then die "Only ${mem_mb} MB RAM. Kenareham needs at least 2 GB (8 GB recommended for 100-500 users)."
    elif (( mem_mb < 3500 )); then warn "${mem_mb} MB RAM is enough to start, but video calls and many users want 8 GB."
    else ok "${mem_mb} MB RAM"; fi
  fi

  local free_gb; free_gb=$(df -P / | awk 'NR==2 {printf "%d", $4/1024/1024}')
  if   (( free_gb < 8 ));  then die "Only ${free_gb} GB free on /. At least 10 GB is needed (images, database, uploads)."
  elif (( free_gb < 20 )); then warn "${free_gb} GB free on /: plan for growth (uploads, database, backups)."
  else ok "${free_gb} GB free disk space"; fi

  # Data from an earlier installation of this folder without its secrets: new secrets would not open that database.
  local left; left="$(leftover_volume || true)"
  if [[ -n "$left" ]]; then
    if [[ "$DO_FRESH" == 1 ]]; then
      warn "An earlier installation's data was found ($left) and --fresh was given: it will be ERASED."
      if [[ "$ASSUME_YES" != 1 && -t 0 ]]; then
        local typed; read -rp "   Type ERASE to delete the old database and uploaded files: " typed
        [[ "$typed" == ERASE ]] || die "Cancelled: nothing was deleted."
      fi
      if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] docker compose down -v"; else docker compose down -v --remove-orphans; fi
      ok "Old data erased"
    else
      die "Docker already holds a database from an earlier installation of this folder ($left), but deploy/secrets is missing.
   New secrets would not match it, and a new master key would make its encrypted data unreadable. Either:
     - restore the old deploy/secrets folder and .env, or
     - start clean (DELETES the old database and uploaded files):  sudo ./setup-server.sh --fresh"
    fi
  fi

  # On a re-run the ports are held by Kenareham's own containers: that is fine, they are replaced when the stack is updated.
  local own_stack=0
  if own_stack_running; then own_stack=1; fi
  for p in 80 443; do
    if port_in_use "$p" && [[ "$own_stack" != 1 ]]; then
      local who; who=$(ss -ltnpH 2>/dev/null | awk -v p=":$p" '$4 ~ p"$" {print $6}' | head -1)
      die "Port $p is already in use (${who:-unknown process}). Stop that service (for example nginx or apache) and run again."
    fi
  done
  if [[ "$own_stack" == 1 ]]; then ok "Ports 80 and 443 are held by this Kenareham installation (it will be updated)"; else ok "Ports 80 and 443 are free"; fi
  # LiveKit (voice/video) listens on the host itself.
  if [[ "$own_stack" != 1 ]]; then
    for p in 7880 7881; do port_in_use "$p" && die "Port $p (voice/video) is already in use by another program. Stop it and run again."; done
    port_in_use 3478 udp && die "UDP port 3478 (voice/video relay) is already in use by another program (a TURN/STUN server?). Stop it and run again."
  fi

  command -v curl >/dev/null 2>&1 || { info "Installing curl (needed by the checks and the Docker download)..."; pkg_install curl ca-certificates; }

  check_network
  # A wrong or missing DNS record is found now, before anything is installed (public mode, domain given on the command line).
  if [[ ! -f .env && -n "$DOMAIN" && "$MODE" != lan ]] && ! valid_ipv4 "$DOMAIN" && [[ "$DOMAIN" == *.* && "$DOMAIN" != *.local && "$DOMAIN" != *.lan ]]; then
    check_dns
  fi

  check_clock
  ensure_swap
}

# What the installation downloads, and from where. A server that cannot reach one of these fails in the middle of the build
# with a message from Docker or npm that is hard to read, so test them first and say what it means.
http_status() { # http_status URL -> HTTP status, or 000 when nothing answered (one retry)
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "$1" 2>/dev/null || true)"
  [[ "$code" != 000 && -n "$code" ]] || code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$1" 2>/dev/null || true)"
  printf '%s' "${code:-000}"
}

check_network() {
  [[ "$DO_NETWORK_CHECK" == 1 ]] || { info "Network check skipped (--skip-network-check)"; return 0; }
  if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] would test: download.docker.com, registry-1.docker.io (Docker Hub), registry.npmjs.org${DOMAIN:+, acme-v02.api.letsencrypt.org}"; return 0; fi
  local failed=0 code
  check_one() { # check_one "what it is for" URL "what to do"
    code="$(http_status "$2")"
    if [[ "$code" == 000 || "$code" == 403 || "$code" == 451 ]]; then
      warn "Cannot use $1 ($2 answered ${code/000/nothing}). $3"
      failed=$((failed + 1))
    else
      ok "$1 is reachable"
    fi
  }
  if ! command -v docker >/dev/null 2>&1; then
    check_one "Docker's package repository" https://download.docker.com/linux/ubuntu/gpg "Docker cannot be installed from here: use a server outside the blocked region, or install Docker yourself and run again with --skip-docker."
  fi
  check_one "Docker Hub (the database, Redis, Node, Caddy and LiveKit images)" https://registry-1.docker.io/v2/ "Some countries are refused by Docker Hub. Use a server outside that region, or set a registry mirror (\"registry-mirrors\" in /etc/docker/daemon.json) and run this script again."
  check_one "the npm registry (the build downloads the app's packages)" https://registry.npmjs.org/ "The build cannot download the app's packages. Fix the server's outbound internet access or DNS (try: curl -I https://registry.npmjs.org)."
  if [[ -n "$DOMAIN" && "$MODE" != lan ]] && ! valid_ipv4 "$DOMAIN" && [[ "$DOMAIN" == *.* && "$DOMAIN" != *.local && "$DOMAIN" != *.lan ]]; then
    check_one "Let's Encrypt (HTTPS certificates)" https://acme-v02.api.letsencrypt.org/directory "Without it the site has no valid HTTPS certificate. Check outbound access on port 443 and the clock."
  fi
  if (( failed > 0 )); then
    die "$failed required download site(s) cannot be reached from this server (listed above). Nothing was installed. Fix that and run this script again, or use --skip-network-check to try anyway."
  fi
}

# Wrong clocks break HTTPS certificates (Let's Encrypt and the internal CA) and login sessions.
check_clock() {
  command -v timedatectl >/dev/null 2>&1 || return 0
  local synced; synced="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
  if [[ "$synced" == yes ]]; then ok "Clock is synchronized"; return; fi
  [[ "$synced" == no ]] || return 0
  warn "The clock is not synchronized with a time server. Turning time synchronization on."
  run timedatectl set-ntp true || warn "Could not enable time synchronization: check the date with 'timedatectl'."
}

# Building the web app and the API needs more memory than a 2 GB server has: add a swap file so the build is not killed.
ensure_swap() {
  [[ -r /proc/meminfo ]] || return 0
  local mem_mb swap_mb free_gb
  mem_mb=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)
  swap_mb=$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo)
  (( mem_mb < 3500 && swap_mb < 512 )) || return 0
  free_gb=$(df -P / | awk 'NR==2 {printf "%d", $4/1024/1024}')
  (( free_gb >= 12 )) || return 0
  [[ -e /swapfile ]] && return 0
  if confirm "Only $mem_mb MB RAM and no swap: create a 2 GB swap file so the build does not run out of memory?" y; then
    run fallocate -l 2G /swapfile || run dd if=/dev/zero of=/swapfile bs=1M count=2048
    run chmod 600 /swapfile
    run mkswap /swapfile
    run swapon /swapfile
    if [[ "$DRY_RUN" != 1 ]] && ! grep -q '^/swapfile ' /etc/fstab; then echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
    ok "2 GB swap file created"
  fi
}

# ---------- 2. docker ----------------------------------------------------------
install_docker() {
  step "Docker"
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    ok "Docker and the Compose plugin are already installed ($(docker --version 2>/dev/null | head -1))"
    return
  fi
  [[ "$DO_DOCKER" == 1 ]] || die "Docker (with the compose plugin) is not installed and --skip-docker was given."

  info "Installing Docker Engine from Docker's official repository..."
  pkg_install ca-certificates curl gnupg
  if [[ "$PKG" == apt && ( "$FAMILY" == ubuntu || "$FAMILY" == debian ) ]]; then
    local distro="$OS_ID"
    [[ "$distro" == ubuntu || "$distro" == debian ]] || distro="$FAMILY" # derivatives (Mint, Pop!_OS, ...)
    [[ -n "$OS_CODENAME" ]] || die "Cannot determine the release codename for $OS_PRETTY."
    run install -m 0755 -d /etc/apt/keyrings
    run curl -fsSL "https://download.docker.com/linux/$distro/gpg" -o /etc/apt/keyrings/docker.asc
    run chmod a+r /etc/apt/keyrings/docker.asc
    local arch; arch="$(dpkg --print-architecture 2>/dev/null || echo amd64)"
    write_file /etc/apt/sources.list.d/docker.list 644 <<EOF
deb [arch=$arch signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$distro $OS_CODENAME stable
EOF
    run apt-get -o DPkg::Lock::Timeout=600 update
    pkg_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  else
    warn "$OS_PRETTY is not Debian/Ubuntu: using Docker's convenience installer (https://get.docker.com)."
    confirm "Continue?" y || die "Cancelled."
    if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] curl -fsSL https://get.docker.com | sh"; else curl -fsSL https://get.docker.com | sh; fi
  fi

  run systemctl enable --now docker
  if [[ "$DRY_RUN" != 1 ]]; then
    docker compose version >/dev/null 2>&1 || die "Docker was installed but the compose plugin is missing."
    ok "Installed $(docker --version)"
  fi
}

configure_docker_daemon() {
  step "Docker log rotation"
  local f="${KN_DAEMON_JSON:-/etc/docker/daemon.json}" # override is for tests
  if [[ -s "$f" ]]; then
    ok "$f already exists: leaving your Docker settings alone"
    return
  fi
  write_file "$f" 644 <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "5" }
}
EOF
  run systemctl restart docker
  ok "Container logs are capped at 5 x 10 MB each"
}

# ---------- 3. host security ---------------------------------------------------
detect_ssh_port() {
  if [[ -n "$SSH_PORT" ]]; then return; fi
  # the port this very session is using is the safest to keep open
  if [[ -n "${SSH_CONNECTION:-}" ]]; then SSH_PORT="$(awk '{print $4}' <<<"$SSH_CONNECTION")"; fi
  if [[ -z "$SSH_PORT" ]] && command -v ss >/dev/null 2>&1; then
    SSH_PORT="$(ss -ltnpH 2>/dev/null | awk '/sshd/ {n = split($4, a, ":"); print a[n]; exit}')"
  fi
  if [[ -z "$SSH_PORT" && -r /etc/ssh/sshd_config ]]; then
    SSH_PORT="$(awk 'tolower($1) == "port" {print $2; exit}' /etc/ssh/sshd_config)"
  fi
  SSH_PORT="${SSH_PORT:-22}"
}

setup_firewall() {
  step "Firewall"
  [[ "$DO_FIREWALL" == 1 ]] || { info "Skipped (--skip-firewall)"; return; }
  detect_ssh_port
  info "SSH port to keep open: $SSH_PORT"

  # Ports: web (80/443, 443/udp = HTTP/3), voice/video (TURN 3478/udp, TCP fallback 7881, media 50000-50100/udp, TURN relay 50200-50300/udp)
  # Keep the voice ports in step with install.sh (livekit.yaml).
  if [[ "$PKG" == apt ]]; then
    command -v ufw >/dev/null 2>&1 || pkg_install ufw
    if [[ "$DRY_RUN" != 1 ]] && ufw status 2>/dev/null | grep -q "Status: active"; then
      info "ufw is already active: adding the Kenareham rules to it"
    elif ! confirm "Enable the ufw firewall (SSH on port $SSH_PORT stays open)?" y; then
      warn "Firewall left unchanged. Open these ports yourself: $SSH_PORT/tcp 80/tcp 443/tcp 443/udp 3478/udp 7881/tcp 50000:50100/udp 50200:50300/udp"
      return
    fi
    run ufw default deny incoming
    run ufw default allow outgoing
    run ufw limit "$SSH_PORT/tcp" comment 'SSH (rate limited)'
    run ufw allow 80/tcp comment 'Kenareham HTTP (certificates)'
    run ufw allow 443/tcp comment 'Kenareham HTTPS'
    run ufw allow 443/udp comment 'Kenareham HTTP/3'
    run ufw allow 3478/udp comment 'Kenareham TURN'
    run ufw allow 7881/tcp comment 'Kenareham media TCP fallback'
    run ufw allow 50000:50100/udp comment 'Kenareham media'
    run ufw allow 50200:50300/udp comment 'Kenareham TURN relay'
    # Caddy (in a container) talks to LiveKit on the host through Docker's private networks only.
    run ufw allow from 172.16.0.0/12 to any port 7880 proto tcp comment 'LiveKit signaling (Docker networks only)'
    run ufw --force enable
    ok "ufw is active"
  elif command -v firewall-cmd >/dev/null 2>&1; then
    run firewall-cmd --permanent --add-port="$SSH_PORT/tcp"
    for p in 80/tcp 443/tcp 443/udp 3478/udp 7881/tcp 50000-50100/udp 50200-50300/udp; do run firewall-cmd --permanent --add-port="$p"; done
    run firewall-cmd --reload
    ok "firewalld rules added"
  else
    warn "No supported firewall tool found. Open these ports yourself: $SSH_PORT/tcp 80/tcp 443/tcp 443/udp 3478/udp 7881/tcp 50000-50100/udp 50200-50300/udp"
  fi
  info "Note: only ports 80 and 443 are published by Docker; the database, Redis and the API are never reachable from outside."
}

setup_fail2ban() {
  step "Brute-force protection (fail2ban)"
  [[ "$DO_FAIL2BAN" == 1 ]] || { info "Skipped (--skip-fail2ban)"; return; }
  [[ "$PKG" == apt || "$PKG" == dnf || "$PKG" == yum ]] || { warn "Skipped: unsupported package manager"; return; }
  detect_ssh_port
  command -v fail2ban-client >/dev/null 2>&1 || pkg_install fail2ban
  # the "systemd" backend below reads sshd's log from the journal (Debian 12 and new Ubuntu have no auth.log) and needs this module;
  # it is only a "recommended" package, which we do not install
  if [[ "$PKG" == apt ]]; then dpkg -s python3-systemd >/dev/null 2>&1 || pkg_install python3-systemd || true; fi
  write_file /etc/fail2ban/jail.d/kenareham.local 644 <<EOF
# Managed by Kenareham setup-server.sh
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
port    = $SSH_PORT
backend = systemd
EOF
  if run systemctl enable --now fail2ban && run systemctl restart fail2ban; then
    ok "SSH: 5 failed logins in 10 minutes bans the address for 1 hour"
  else
    warn "fail2ban did not start (see: systemctl status fail2ban). The server works without it; fix it later or rerun with --skip-fail2ban."
  fi
}

setup_auto_updates() {
  step "Automatic security updates"
  [[ "$DO_AUTO_UPDATES" == 1 ]] || { info "Skipped (--skip-auto-updates)"; return; }
  if [[ "$PKG" != apt ]]; then warn "Skipped: automatic updates are only configured on Debian/Ubuntu."; return; fi
  command -v unattended-upgrade >/dev/null 2>&1 || pkg_install unattended-upgrades
  write_file /etc/apt/apt.conf.d/20auto-upgrades 644 <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
  # Docker upgrades restart every container: leave those to you (see ./kenareham.sh update).
  write_file /etc/apt/apt.conf.d/51kenareham-unattended 644 <<'EOF'
// Managed by Kenareham setup-server.sh
Unattended-Upgrade::Package-Blacklist { "docker-ce"; "docker-ce-cli"; "containerd.io"; "docker-compose-plugin"; "docker-buildx-plugin"; };
Unattended-Upgrade::Automatic-Reboot "false";
EOF
  ok "Security updates install automatically; the server is never rebooted on its own"
}

# ---------- 4. kenareham configuration ------------------------------------------
valid_ipv4() { [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; }

choose_mode_and_domain() {
  step "Kenareham configuration"
  if [[ -f .env ]]; then
    local cur_mode cur_domain
    cur_mode="$(grep -E '^KENAREHAM_MODE=' .env | cut -d= -f2-)"
    cur_domain="$(grep -E '^KENAREHAM_DOMAIN=' .env | cut -d= -f2-)"
    ok "Already configured (.env): mode=$cur_mode domain=$cur_domain. Keeping your secrets and settings."
    MODE="$cur_mode"; DOMAIN="$cur_domain"
    return
  fi

  if [[ -z "$MODE" ]]; then
    if [[ -n "$DOMAIN" ]] && ! valid_ipv4 "$DOMAIN" && [[ "$DOMAIN" == *.* && "$DOMAIN" != *.local && "$DOMAIN" != *.lan ]]; then
      MODE=public
    elif [[ "$ASSUME_YES" == 1 || ! -t 0 ]]; then
      die "Cannot decide public or lan mode: pass --mode public|lan (and --domain)."
    else
      echo "   1) public: this server has a domain name and is reachable from the internet (automatic HTTPS)"
      echo "   2) lan   : no public domain (home/office network or VPN); uses an internal certificate"
      local c; read -rp "   Choose [1/2]: " c
      case "$c" in 1) MODE=public ;; 2) MODE=lan ;; *) die "Invalid choice." ;; esac
    fi
  fi
  [[ "$MODE" == public || "$MODE" == lan ]] || die "--mode must be 'public' or 'lan'."

  if [[ -z "$DOMAIN" && "$MODE" == lan ]]; then
    # No name given: clients can use this machine's own address.
    DOMAIN="$(primary_ip)"
    if [[ -n "$DOMAIN" ]]; then
      if [[ "$ASSUME_YES" == 1 || ! -t 0 ]]; then info "No --domain given: using this machine's address $DOMAIN"
      else
        local answer; read -rp "   Hostname or IP clients will use [$DOMAIN]: " answer
        DOMAIN="${answer:-$DOMAIN}"
      fi
    fi
  fi
  if [[ -z "$DOMAIN" ]]; then
    [[ "$ASSUME_YES" == 1 || ! -t 0 ]] && die "--domain is required when running unattended."
    if [[ "$MODE" == public ]]; then read -rp "   Domain name (e.g. chat.example.com): " DOMAIN
    else read -rp "   Hostname or IP clients will use (e.g. 192.168.1.10): " DOMAIN; fi
  fi
  [[ -n "$DOMAIN" ]] || die "A domain/hostname is required."
  validate_host_input

  if [[ "$MODE" == public ]]; then
    valid_ipv4 "$DOMAIN" && die "Public mode needs a domain name, not an IP address (use --mode lan for a bare IP)."
    check_dns
  else
    [[ -n "$NODE_IP" ]] || NODE_IP="$(primary_ip)"
    [[ -n "$NODE_IP" ]] && info "Voice/video address: $NODE_IP" || warn "Could not detect this server's LAN address: pass --node-ip."
  fi
}

DNS_CHECKED=0
check_dns() {
  [[ "$DO_DNS_CHECK" == 1 && "$DNS_CHECKED" == 0 ]] || return 0
  DNS_CHECKED=1
  local want have
  want="$(public_ip)"
  have="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1; exit}')"
  if [[ -z "$have" ]]; then
    warn "$DOMAIN does not resolve yet. Point its A record at ${want:-the public IP of this server}; HTTPS certificates are issued once it does."
  elif [[ -n "$want" && "$have" != "$want" ]]; then
    warn "$DOMAIN points to $have but the public address of this server looks like $want."
    warn "Let's Encrypt will fail until the A record matches. If the record goes through a proxy or CDN (an orange cloud at Cloudflare, the CDN switch at ArvanCloud), turn the proxy OFF: the record must be 'DNS only' and show this server's own address; a CDN answers instead of this server, so no certificate can be issued and voice and video cannot pass through it. (Really behind NAT? Use --skip-dns-check.)"
    confirm "Continue anyway?" y || die "Cancelled: fix the DNS record and run again."
  else
    ok "$DOMAIN resolves to this server (${have})"
  fi
}

run_installer() {
  if [[ -f .env ]]; then
    # Keeps .env and the secrets; rewrites deploy/livekit/livekit.yaml so config changes in a newer version apply.
    [[ "$DRY_RUN" == 1 ]] || bash ./install.sh --if-missing >/dev/null
    return
  fi
  if [[ "$DRY_RUN" == 1 ]]; then
    info "[dry-run] KENAREHAM_MODE=$MODE KENAREHAM_DOMAIN=$DOMAIN KENAREHAM_NODE_IP=${NODE_IP:-} ./install.sh --if-missing"
    info "          would create .env, deploy/secrets/* (random passwords + master key) and deploy/livekit/livekit.yaml"
    return
  fi
  KN_FROM_SETUP=1 KENAREHAM_MODE="$MODE" KENAREHAM_DOMAIN="$DOMAIN" KENAREHAM_NODE_IP="${NODE_IP:-}" KENAREHAM_MASTER_KEY_FILE="$MASTER_KEY_FILE" bash ./install.sh --if-missing
}

# ---------- 5. start ------------------------------------------------------------
dc() { run docker compose "$@"; }

# The API (user id 1000) writes its log files here (docs/LOGGING.md). If the folder does not exist, Docker creates it owned by root.
ensure_logs_dir() {
  run mkdir -p deploy/logs
  if [[ "$DRY_RUN" != 1 ]]; then
    if chown 1000:1000 deploy/logs 2>/dev/null; then chmod 750 deploy/logs; else chmod 777 deploy/logs; fi
  fi
}

# Says what a failed build means, for the failures a fresh server really has.
explain_build_failure() { # explain_build_failure LOGFILE
  local f="$1" found=0
  hint() { if grep -Eqi "$1" "$f"; then warn "$2"; found=1; fi; }
  hint 'toomanyrequests|pull rate limit' "Docker Hub's download limit was reached. Wait a while (an hour or so) and run this script again, or log in with a free account: docker login."
  hint '403 Forbidden|denied:.*(forbidden|sanction)|unexpected status[^\n]*403' "Docker Hub (or another registry) refused this server's address. Some countries are blocked: use a server in another region, or set a registry mirror in /etc/docker/daemon.json (\"registry-mirrors\") and run this script again."
  hint 'i/o timeout|TLS handshake timeout|no such host|Temporary failure in name resolution|connection reset by peer|dial tcp[^\n]*(timeout|refused|unreachable)|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN' "A download failed because of the network (a timeout or a name that did not resolve). Check the server's DNS and outbound internet (curl -I https://registry.npmjs.org), then run this script again: finished steps are skipped."
  hint 'no space left on device' "The disk is full. Free space (docker system prune -f removes unused images) and run this script again."
  hint 'exit code: 137|Killed|out of memory|Cannot allocate memory' "The build ran out of memory. Add swap (sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile) and run this script again."
  hint 'port is already allocated|address already in use' "Port 80 or 443 is used by another program. Stop it (sudo ss -ltnp | grep -E ':(80|443) ') and run this script again."
  hint 'ERR_PNPM_FETCH|ERR_PNPM_NO_OFFLINE|ERR_PNPM_META_FETCH|ERR_SOCKET_TIMEOUT|Socket timeout' "pnpm could not download a package: the npm registry is slow or not reachable from here. Run this script again (packages that arrived are kept, so each attempt gets further), or download from an npm mirror you trust: ./kenareham.sh npm-mirror <url>, then run this script again."
  [[ "$found" == 1 ]] || info "No known cause recognized. Send the output of:  ./kenareham.sh report"
}

start_stack() {
  step "Building and starting Kenareham"
  [[ "$DO_START" == 1 ]] || { info "Skipped (--no-start). Start later with: docker compose up -d --build"; return; }
  ensure_logs_dir
  info "First build downloads and compiles everything: this takes a few minutes."
  if [[ "$DRY_RUN" == 1 ]]; then dc up -d --build; return; fi
  local out; out="$(mktemp /tmp/kenareham-build.XXXXXX)"
  if ! docker compose up -d --build 2>&1 | tee "$out"; then
    echo
    explain_build_failure "$out"
    docker compose ps || true
    docker compose logs --tail 40 || true
    bash ./kenareham.sh diagnose || true
    rm -f "$out"
    die "Starting the containers failed. The log above shows why; fix it and run this script again."
  fi
  rm -f "$out"
}

service_health() { # echoes healthy|starting|unhealthy|none|missing
  local id; id="$(docker compose ps -q "$1" 2>/dev/null | head -1)"
  [[ -n "$id" ]] || { echo missing; return; }
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing
}

wait_until_ready() {
  step "Waiting for Kenareham to become healthy"
  [[ "$DO_START" == 1 ]] || { info "Skipped"; return; }
  if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] wait up to 3 minutes for postgres, redis and api to report healthy, then GET https://$DOMAIN/api/health"; return; fi

  local deadline=$((SECONDS + 180)) st
  while (( SECONDS < deadline )); do
    st="$(service_health api)"
    [[ "$st" == healthy ]] && break
    if [[ "$st" == exited || "$st" == dead || "$st" == unhealthy ]]; then
      docker compose logs --tail 40 api || true
      bash ./kenareham.sh diagnose || true
      die "The API is $st. See the log above (a common cause: a wrong or unreadable secret file)."
    fi
    printf '   waiting for the API (%s)...\r' "$st"
    sleep 3
  done
  [[ "$(service_health api)" == healthy ]] || { docker compose logs --tail 40 api || true; bash ./kenareham.sh diagnose || true; die "The API did not become healthy within 3 minutes."; }
  ok "API is healthy                       "

  # Caddy has no health check: a crash loop (for example a configuration error) only shows as "restarting".
  local cs=""
  for _ in 1 2 3 4 5 6 7 8; do
    cs="$(service_health caddy)"
    if [[ "$cs" == running || "$cs" == healthy ]]; then sleep 3; cs="$(service_health caddy)"; fi # still up after a moment?
    [[ "$cs" == running || "$cs" == healthy ]] && break
    sleep 3
  done
  if [[ "$cs" != running && "$cs" != healthy ]]; then
    warn "Caddy (the web server) is $cs, so https://$DOMAIN cannot answer. Its log:"
    docker compose logs --tail 15 caddy 2>&1 | sed 's/^/      /' || true
    bash ./kenareham.sh diagnose || true
  fi

  # Through the reverse proxy, as a browser would reach it (certificate checks skipped: it may still be being issued).
  local body
  body="$(curl -ksS --max-time 15 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/health" 2>/dev/null || true)"
  if [[ "$body" == *'"status":"ok"'* ]]; then ok "HTTPS entrance answers at https://$DOMAIN"; else
    warn "The API is up but https://$DOMAIN did not answer yet. Caddy may still be getting the certificate."
    warn "Check:  docker compose logs caddy"
  fi

  # Voice and video need LiveKit on the host (it is not behind Caddy's health check).
  local lk=0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS --max-time 3 http://127.0.0.1:7880/ >/dev/null 2>&1; then lk=1; break; fi
    sleep 2
  done
  if [[ "$lk" == 1 ]]; then ok "Voice/video server (LiveKit) answers"; else
    warn "LiveKit did not answer on port 7880: voice and video will not work. Check:  docker compose logs livekit"
  fi
}

# ---------- 6. backups ------------------------------------------------------------
setup_backups() {
  step "Daily encrypted backup"
  [[ "$DO_BACKUPS" == 1 ]] || { info "Skipped (--skip-backups). Turn it on later with: ./kenareham.sh backup-schedule on"; return; }
  if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] ./kenareham.sh backup-schedule on   (daily at 03:15, keeps the newest 14)"; info "[dry-run] ./kenareham.sh backup   (a first backup right away, to prove it works)"; return; fi
  if [[ "$DO_START" != 1 ]]; then info "Skipped (the stack was not started). Later: ./kenareham.sh backup-schedule on"; return; fi
  bash ./kenareham.sh backup-schedule on || warn "Could not schedule the daily backup. Turn it on later with: ./kenareham.sh backup-schedule on"
  # A first backup now proves the whole chain works on this server (database dump, files, encryption, reading it back).
  bash ./kenareham.sh backup --quiet && ok "First backup made and checked (./kenareham.sh backup-list)" \
    || warn "The first backup failed: run  ./kenareham.sh backup  to see why."
}

# ---------- 7. summary ------------------------------------------------------------
print_summary() {
  step "All done"
  local token=""
  if [[ "$DRY_RUN" != 1 && "$DO_START" == 1 ]]; then
    token="$(docker compose logs --no-log-prefix api 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | awk '/one-time token/ {found=1; next} found && NF {print $1; exit}' || true)"
  fi
  echo
  echo "   ${BOLD}Open:${RESET}  https://${DOMAIN}/setup"
  if [[ -n "$token" ]]; then
    echo "   ${BOLD}One-time owner setup token:${RESET}  ${GOLD}${token}${RESET}"
    echo "   (create the owner account with it; it stops working once an owner exists)"
  else
    echo "   If the owner account is not created yet, the token is in:  docker compose logs api | grep -A4 'first-time setup'"
  fi
  echo
  echo "   ${BOLD}Back this up now, somewhere safe and offline:${RESET}  $SCRIPT_DIR/deploy/secrets/master_key"
  echo "   Without it the stored messages and every backup cannot be decrypted, and it cannot be recovered."
  [[ "$DO_BACKUPS" == 1 ]] && echo "   Backups run daily into $SCRIPT_DIR/backups (encrypted). Copy them to ANOTHER machine too: see docs/BACKUPS.md."
  echo
  echo "   Manage the server:  ./kenareham.sh status | logs | update | doctor | diagnose"
  echo "   Something wrong?    ./kenareham.sh report   (one block of text to send to whoever helps you; no secrets in it)"
  if [[ "$MODE" == public ]]; then
    echo
    echo "   ${BOLD}Provider firewall:${RESET} many VPS providers (Hetzner, AWS, Azure, Oracle, ...) have their own firewall in front of the server."
    echo "   Allow there too: 80/tcp 443/tcp 443/udp 3478/udp 7881/tcp 50000-50100/udp 50200-50300/udp (plus SSH)."
    echo "   Without the voice ports people can join a call but hear nothing."
  fi
  if [[ "$MODE" == lan ]]; then
    echo
    echo "   LAN mode: every device must trust the internal certificate once."
    echo "   Export it with  ./kenareham.sh ca  and install kenareham-root-ca.crt on the devices."
  fi
  [[ "$DRY_RUN" == 1 ]] && echo && echo "   ${YELLOW}This was a dry run: nothing was changed.${RESET}"
  if [[ "$DRY_RUN" != 1 && "$DO_START" == 1 ]]; then
    echo
    echo "   Final check (./kenareham.sh doctor):"
    bash ./kenareham.sh doctor 2>&1 | sed 's/^/   /' || warn "The check found problems: read the lines marked above, then run  ./kenareham.sh doctor  after fixing."
  fi
  true
}

# ---------- main ------------------------------------------------------------------
main() {
  require_root
  if [[ "$DRY_RUN" != 1 && "${KN_SKIP_ROOT:-}" != 1 && -w /var/log ]]; then
    exec > >(tee -a /var/log/kenareham-setup.log) 2>&1
    echo "(log: /var/log/kenareham-setup.log)"
  fi
  printf '%sKenareham server setup%s%s\n' "$GOLD$BOLD" "$RESET" "$([[ "$DRY_RUN" == 1 ]] && echo '  (dry run)')"

  validate_host_input # a wrong --domain is reported now, before anything is installed
  preflight
  install_docker
  configure_docker_daemon
  setup_firewall
  setup_fail2ban
  setup_auto_updates
  choose_mode_and_domain
  run_installer
  start_stack
  wait_until_ready
  setup_backups
  print_summary
}

main "$@"
