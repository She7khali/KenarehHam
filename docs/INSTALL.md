# Installing Kenareham on a server

One command sets up a fresh Linux server: it installs Docker, secures the machine, creates all secrets and starts Kenareham.

## Before you start

| You need | Notes |
|---|---|
| A Linux server | Ubuntu 22.04/24.04 or Debian 12 recommended. 4 vCPU / 8 GB RAM / 80 GB disk is the target size (2 GB RAM is the hard minimum). Root or `sudo` access. |
| A domain name (public mode) | Create an **A record** (for example `chat.example.com`) that points at the server's public IP address **before** running the script, so HTTPS certificates can be issued. |
| Open ports | The script opens them on the host firewall. If your provider has its own firewall (cloud security group), allow the same ports there: `22` (SSH) `80/tcp` `443/tcp` `443/udp` `3478/udp` `7881/tcp` `50000-50100/udp` `50200-50300/udp`. |
| No other web server | Ports 80 and 443 must be free (stop nginx/apache if they are installed). |
| Outbound internet | The installation downloads from `download.docker.com` (Docker), Docker Hub `registry-1.docker.io` (the database, Redis, Node, Caddy and LiveKit images), `registry.npmjs.org` (the app's packages while building) and, in public mode, `acme-v02.api.letsencrypt.org` (HTTPS certificates). The script tests all of them first and stops with an explanation if one cannot be reached. **Docker Hub refuses connections from some countries**: use a server outside such a region, or set a registry mirror (see Troubleshooting). |

No domain, or a home/office network? Use **LAN mode** (see below).

## Install

Get the files onto the server first, in one of two ways:

```bash
# A) from a package (kenareham-<version>.tar.gz): on your own computer, then on the server
scp kenareham-1.2.0.tar.gz root@SERVER_IP:/root/        # replace SERVER_IP with the server's real address
ssh root@SERVER_IP
tar xzf kenareham-1.2.0.tar.gz

# B) from git
git clone <your repository url> kenareham
```

Then:

```bash
cd kenareham
sudo ./setup-server.sh --domain chat.example.com
```

Unattended (no questions), for scripts and provisioning tools:

```bash
sudo ./setup-server.sh --domain chat.example.com --yes
```

Preview everything it would do without changing anything:

```bash
./setup-server.sh --dry-run --domain chat.example.com
```

When it finishes it prints the address to open and a **one-time owner setup token**. Open `https://<your domain>/setup`, paste the token and create the owner account. The first build takes a few minutes.

## What the script does

1. **Checks the machine:** the address you gave is a real one (not a placeholder such as `VM_IP`), RAM, disk space, ports 80/443 and the voice ports free, that every download site above can be reached, that the domain's DNS record points at this server (before anything is installed), clock synchronized, a leftover database from an earlier installation (see `--fresh`), and a swap file on small servers (under 3.5 GB RAM) so the build is not killed. On a fresh Ubuntu it waits for the first-boot updater to release the package lock.
2. **Installs Docker Engine + Compose** from Docker's official repository (skipped if already installed; other Linux families use Docker's convenience installer).
3. **Docker log rotation:** container logs are capped (5 files x 10 MB) so the disk cannot fill. Your own `/etc/docker/daemon.json` is never overwritten.
4. **Firewall (ufw, or firewalld):** deny everything incoming except SSH (rate-limited; your current SSH port is detected and kept open so you are not locked out), 80, 443, and the voice/video ports. Docker publishes only 80 and 443; the database, Redis and the API are never reachable from outside.
5. **fail2ban:** 5 failed SSH logins in 10 minutes bans the address for an hour.
6. **Automatic security updates** (Debian/Ubuntu): installed automatically, never reboots by itself, and leaves Docker packages alone so a Docker upgrade never restarts your containers unexpectedly.
7. **Configuration:** runs `./install.sh`, which creates `.env`, random passwords and the **master encryption key** in `deploy/secrets/`, and the LiveKit (video) config.
8. **Builds and starts** the containers, waits until the API is healthy, checks the HTTPS entrance and the voice server, prints the setup token, and finishes with a `doctor` check. If the API does not start it reads the logs and says what is wrong (`./kenareham.sh diagnose`).
9. **Daily encrypted backup:** turns on the systemd timer (about 03:15, newest 14 kept) and makes a first backup straight away, which proves the whole chain works on this server. Skip with `--skip-backups`.

It is safe to run again: finished steps are skipped and existing secrets are never replaced. A log is written to `/var/log/kenareham-setup.log`.

### Options

| Option | Meaning |
|---|---|
| `--domain NAME` | public domain, or the hostname/IP clients use in LAN mode |
| `--mode public\|lan` | public = Let's Encrypt HTTPS (default for a real domain); lan = internal certificate |
| `--node-ip IP` | address clients use for voice/video in LAN mode (detected if omitted) |
| `--ssh-port PORT` | SSH port to keep open (detected if omitted) |
| `-y`, `--yes` | no questions |
| `--master-key-file FILE` | moving to a new server: use the saved master key so old backups can be restored (see [BACKUPS.md](BACKUPS.md)) |
| `--skip-backups` | do not turn on the daily encrypted backup |
| `--fresh` | erase an earlier installation's database and files (you must type ERASE) and start clean. Only needed when the old `deploy/secrets` is gone |
| `--skip-docker`, `--skip-firewall`, `--skip-fail2ban`, `--skip-auto-updates`, `--skip-dns-check`, `--skip-network-check` | skip a step |
| `--no-start` | configure only; start later with `./kenareham.sh up` |
| `--dry-run` | print every command instead of running it |

## LAN mode (no public domain)

```bash
sudo ./setup-server.sh --mode lan --domain 192.168.1.10 --yes
./kenareham.sh ca        # writes kenareham-root-ca.crt
```

The server uses its own certificate authority, so every device must trust `kenareham-root-ca.crt` once (HTTPS is mandatory: browsers block camera and microphone without it). Install it as a trusted root certificate on Windows, macOS, Android, iOS or Linux.

## Back up the master key

```bash
sudo cp deploy/secrets/master_key /somewhere/safe/offline
```

Everything stored in the database (messages) and every uploaded file is encrypted with this key. **If it is lost, the data cannot be read, and it cannot be recovered.** Keep it separate from database dumps.

## Day-to-day: `./kenareham.sh`

| Command | What it does |
|---|---|
| `./kenareham.sh status` | containers and their health |
| `./kenareham.sh logs [service]` | follow the logs (`api`, `caddy`, `postgres`, `redis`, `livekit`) |
| `./kenareham.sh token` | show the owner setup token (only valid before the owner exists) |
| `./kenareham.sh update` | take a backup, pull the latest code, rebuild, restart, wait until healthy (`--no-backup` to skip the backup) |
| `./kenareham.sh doctor` | check secrets, config, container health, HTTPS answer, voice server, firewall rules, clock, disk, exposed ports, and known problems in the logs |
| `./kenareham.sh report` | **one block of text for a bug report**: version, services, `doctor`, the recent errors of every log and container, with addresses shortened and secrets hidden. Saved in `reports/` too (see [LOGGING.md](LOGGING.md)) |
| `./kenareham.sh log` | the log files (one per kind of event, in `deploy/logs`) with sizes and problem counts; `log error 100` reads one, `log find <reference>` searches all, `log follow voice` watches one live |
| `./kenareham.sh diagnose` | only the log check: recognizes the problems seen on real servers and prints how to fix each |
| `./kenareham.sh backup` | encrypted backup of the database and uploaded files into `./backups/` (see [BACKUPS.md](BACKUPS.md)) |
| `./kenareham.sh backup-list` / `backup-verify [--deep]` | list backups / prove one is complete and readable (`--deep` rehearses a restore) |
| `./kenareham.sh restore <folder>` | replace everything with a backup (asks first, saves the current state first) |
| `./kenareham.sh backup-schedule on\|off\|status` | the daily automatic backup (systemd timer) |
| `./kenareham.sh up` / `down` / `restart` | start / stop / restart |
| `./kenareham.sh ca` | export the LAN-mode root certificate |
| `./kenareham.sh clamav on` / `off` / `status` | optional antivirus scanner for uploads (about 1-2 GB RAM, downloads virus signatures on first start). Then require scans in the admin dashboard (Settings, per server or per user) |
| `./kenareham.sh npm-mirror <url>` / `off` / `status` | download the app's packages from an npm mirror when `registry.npmjs.org` is slow or blocked from the server (takes effect at the next `update`); use only a mirror you trust |

The script re-runs itself with `sudo` when it needs to read the secrets.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `Port 80/443 is already in use` | another web server is running: stop it (`sudo systemctl stop nginx apache2`) and run again |
| Browser shows a certificate error on a real domain | DNS does not point at this server yet, or the provider firewall blocks 80/443; Caddy retries automatically. See `./kenareham.sh logs caddy` |
| `The API is unhealthy` | `./kenareham.sh logs api`. A wrong or unreadable file in `deploy/secrets/` is the usual cause; `./kenareham.sh doctor` checks them |
| Video calls fail | `3478/udp`, `7881/tcp`, `50000-50100/udp` and `50200-50300/udp` must be open in the provider firewall too; `./kenareham.sh doctor` checks the host firewall |
| `looks like a placeholder` | you typed an example value (`VM_IP`, `<your-ip>`); use the server's real IP address or domain name |
| Anything else | run `./kenareham.sh diagnose`, then `./kenareham.sh doctor` |
| `Could not get lock /var/lib/dpkg/lock-frontend` | a new Ubuntu installs updates in the background for a few minutes. Wait until `pgrep -a unattended-upgr` prints nothing and run the same command again (finished steps are skipped). Newer versions of the script wait for the lock by themselves |
| `password authentication failed for user "kenareham"` in the API log | the secrets in `deploy/secrets` no longer match the database volume (usually after the Kenareham folder was deleted and unpacked again). Restore the old `deploy/secrets` and `.env`, or, if the data does not matter, `sudo ./setup-server.sh --fresh` (deletes the database, files and certificates). The setup refuses to create new secrets next to an existing database volume |
| Locked out of SSH | the script keeps your current SSH port open; if you use a different port later, `sudo ufw allow <port>/tcp` |
| `Cannot use Docker Hub ... answered 403`, or the build fails with `403 Forbidden` from `auth.docker.io` | Docker Hub refuses this server's address (some countries are blocked). Use a server in another region, or put a registry mirror in `/etc/docker/daemon.json` (`{"registry-mirrors": ["https://<your mirror>"]}`; if the file already exists, merge the key into it), `sudo systemctl restart docker`, and run the script again |
| `toomanyrequests` while pulling images | Docker Hub's anonymous download limit. Wait an hour, or `docker login` with a free account, and run the script again |
| The build stops with `ERR_SOCKET_TIMEOUT` or `ERR_PNPM_FETCH` (packages from `registry.npmjs.org` time out) | the connection to the npm registry is slow or throttled. Run the same command again: packages that arrived are kept, so each attempt gets further. If it keeps failing, use an npm mirror you trust: `./kenareham.sh npm-mirror https://your-mirror` and run the update (or setup) again; `./kenareham.sh npm-mirror off` goes back. Mirrors run for servers in Iran include `https://mirror-npm.runflare.com` (Runflare) and `https://package-mirror.liara.ir/repository/npm/` (Liara); they are third parties, so test first (`curl -I <mirror>/pnpm`) and keep strict TLS on. The packages are still checked against the integrity hashes in `pnpm-lock.yaml` |
| The build stops with `i/o timeout`, `no such host` or `ECONNRESET` | the server's DNS or outbound internet is unreliable. Test with `curl -I https://registry.npmjs.org` and `curl -I https://registry-1.docker.io/v2/`; fix it and run the script again (finished steps are skipped). The script explains these failures itself |
| The build is `Killed` / `exit code: 137` | out of memory: add swap (`sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`) and run the script again. Servers under 3.5 GB RAM get a swap file from the script |
| `The domain does not resolve yet` / `points to X but this server is Y` | the A record is missing or wrong. Fix it at your domain provider, check with `nslookup <domain>`, then run the script again |
| People join a call but nobody hears anything, and the provider firewall is open | in public mode LiveKit learns the server's public address from a STUN server (Google's by default). If the server cannot reach it, set the address yourself: add `KENAREHAM_NODE_IP=<the server's public IPv4>` to `.env`, then `./kenareham.sh update` (or on a new install: `--node-ip <address>`), and `./kenareham.sh restart livekit` |
| `doctor` says `caddy is restarting` and the site does not answer | Caddy rejected its configuration. `docker compose logs --tail 30 caddy` shows the line. To test the file without touching the running server: `docker run --rm -v "$PWD/deploy/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -e KENAREHAM_DOMAIN=<your domain> -e KENAREHAM_LOCAL_CERTS= caddy:2.8-alpine caddy validate --config /etc/caddy/Caddyfile` (add `local_certs` after `KENAREHAM_LOCAL_CERTS=` for LAN mode); it prints `Valid configuration` or the error |
| The Caddy log shows `challenge failed ... Invalid response ... 502` or `tls: no application protocol`, and the address in the error is not your server's | the domain's DNS record goes through a proxy or CDN (Cloudflare's orange cloud, ArvanCloud's CDN switch), so the certificate check reaches the CDN instead of your server. In the DNS panel set the record to **DNS only** (no proxy) and make sure it shows the server's own IPv4 (`nslookup <domain>` on your PC). Caddy retries by itself every minute; or `docker compose restart caddy` |
| Forgot the setup token | `./kenareham.sh token` |
| `log_files_unavailable` in `./kenareham.sh logs api`, or `doctor` says the API cannot write its log files | the folder `deploy/logs` is owned by root (it was created by `docker compose`). `sudo chown -R 1000:1000 deploy/logs`, then `./kenareham.sh restart api`. Nothing is lost meanwhile: everything still reaches `./kenareham.sh logs api` |
| Something broke and you do not know why | `./kenareham.sh report`, copy everything, send it with what you did ([LOGGING.md](LOGGING.md)) |

## Voice and video

Voice channels and calls run on a self-hosted LiveKit server that `docker compose` starts next to the app (host networking). Browsers connect to it through the same HTTPS address (`/rtc`), and the media itself flows over UDP:

- Open `3478/udp`, `7881/tcp`, `50000-50100/udp` and `50200-50300/udp` (TURN relay, used when a direct path is blocked) in your **provider's firewall** as well (the setup script opens them on the host). Without them, people can join a room but hear nothing.
- Camera, microphone and screen sharing need HTTPS in the browser, which is already mandatory (LAN mode: install the root certificate on every device).
- In LAN mode the server advertises the address given with `--node-ip` (or detected); clients must be able to reach that address.
- The platform owner sets the maximum people per room under Admin, Settings (default 25). One person can be in one room at a time.
- `./kenareham.sh doctor` checks that LiveKit is running. Server-side mute and disconnect go through an internal-only Caddy port (8081, never published).

(Verified only against a fake LiveKit so far; not yet on a real server.)

## Uploaded files

Attachments are stored encrypted in the Docker volume `uploads` (not in the database), and `./kenareham.sh backup` includes them (as one encrypted archive next to the database dump). Keep `deploy/secrets/master_key` safe and off the server: without it neither the files, the messages nor the backups can be read.

## Status of this guide

The scripts were checked with `bash -n`, `shellcheck`, `--dry-run` on simulated Ubuntu, Debian, Mint and Rocky systems, and a simulation with a fake `docker`. They have **not yet been run on a real server with real Docker**: expect to report small fixes from the first real install.

## Installing the app and notifications (for the people who use it)

- **Install:** in Chrome, Edge or Samsung Internet people open Account, Notifications and press Install (or use the browser's install icon). On iPhone and iPad: Share, then Add to Home Screen. This needs HTTPS (LAN mode: the root certificate must be trusted on the device).
- **Notifications:** Account, Notifications, "Turn on notifications". The message travels through the browser maker's push service (Google, Mozilla or Apple), encrypted, and says only "New message", "Incoming call" and the like. On iPhone and iPad it works only once the app is added to the Home Screen.
- **For the owner:** the API container needs outbound internet (HTTPS) to reach those push services; compose already allows it. Admin, Settings has a switch to turn push off completely.
