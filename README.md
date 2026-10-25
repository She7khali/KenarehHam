# Kenareham

A private, self-hosted chat platform in the style of Discord, for a community you know: servers and channels, roles and permissions, replies, threads, reactions, mentions, search, file sharing, direct messages and groups, voice and video calls with screen sharing, notifications, English and Persian (right-to-left), dark and light themes, installable on phones and computers.

**Your data stays yours.** Messages and files are encrypted on your server, nothing is sent to third-party services (no CDNs, analytics or trackers), and registration needs a referral code from an administrator. Administrators cannot read messages. Backups are encrypted. See [docs/SECURITY.md](docs/SECURITY.md) for exactly what is and is not protected.

## Install (one command on a fresh Linux server)

```bash
# get the files onto the server (a git clone, or the kenareham-<version>.tar.gz package: scp it, then tar xzf it)
cd kenareham
sudo ./setup-server.sh --domain chat.example.com
```

It installs Docker, secures the machine (firewall, brute-force protection, automatic security updates), creates all secrets, builds and starts everything, turns on daily encrypted backups and prints a one-time token to create the owner account. No domain? Use `--mode lan` for a home or office network. Full guide: [docs/INSTALL.md](docs/INSTALL.md).

Runs comfortably on 4 vCPU / 8 GB RAM for a few hundred people (2 GB is the minimum).

## Day to day

```bash
./kenareham.sh status | doctor | update | backup | restore | logs | log | report
```

| Guide | For |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | putting it on a server, LAN mode, voice ports, troubleshooting |
| [docs/ADMIN-GUIDE.md](docs/ADMIN-GUIDE.md) | running it: people, servers, reports, settings |
| [docs/LOGGING.md](docs/LOGGING.md) | where the logs are, what is in each, how to report a problem (`./kenareham.sh report`) |
| [docs/BACKUPS.md](docs/BACKUPS.md) | backups, restore, moving to a new server |
| [docs/SECURITY.md](docs/SECURITY.md) | what is protected, against whom, and your duties |

## What is inside

TypeScript throughout. React web app (installable, offline shell, Persian RTL), Fastify API with Socket.IO, PostgreSQL, Redis, self-hosted LiveKit for voice and video, Caddy for HTTPS, all in Docker Compose. Developer documentation (architecture, API, decisions, structure, plan) is in [docs/](docs/README.md); start with [docs/STATUS.md](docs/STATUS.md).

```bash
corepack pnpm@9.15.4 install
corepack pnpm@9.15.4 -r test        # 412 tests
corepack pnpm@9.15.4 -r build
```

## Status

Version 1.3.0. Verified: automated tests, real-browser runs, a real Ubuntu VM install (LAN mode). Before relying on it for something important, finish the checks listed in [docs/STATUS.md](docs/STATUS.md) (a real restore drill, real-device voice and notifications).
