# Status

Last updated: 2026-10-11 · Version: **0.2.0** · Milestone: **M1 complete** (M0 remainder: CI still open)

## Current state

| Area | State |
|---|---|
| Monorepo (pnpm workspaces) | Done. Verified (`corepack pnpm@9.15.4 install`). |
| `packages/shared`: permissions + search normalization | Done. **Verified:** 10 tests. |
| `apps/api`: auth, referral registration, setup, admin API, audit chain, TOTP | Done. **Verified:** 64 tests (Postgres semantics via PGlite), typecheck, built bundle boots (`node dist/main.js`). |
| `apps/web`: setup/login/register/2FA/account/admin dashboard, en+fa RTL, dark/light | Done. **Verified:** typecheck, 3 locale tests, production build, and a manual end-to-end run in the in-app browser (see below). |
| Docker: `docker-compose.yml`, API + Caddy Dockerfiles, Caddyfile, `install.sh` | Written. **Unverified:** Docker is not installed on the dev PC. Compose YAML parses and hardening/networks were checked statically only. |
| Real Postgres (node-postgres path) and real Redis (`RedisKV`) | **Unverified:** only PGlite and MemoryKV were exercised. |
| CI (lint, test, audit, Trivy) | Not started. |
| Worker (`apps/worker`) | Not started. |
| Servers/channels/messages/DMs/voice | Not started (M2+). |

Manual browser run that passed (embedded DB): setup token -> owner created -> referral code created -> invite link prefilled -> member registered -> member blocked from `/admin` (UI redirect + API 403) -> Persian RTL layout -> 2FA setup with QR + 8 recovery codes -> login requires second factor, wrong code rejected, recovery code (lowercase) accepted -> sign-out -> owner sees users and audit log, integrity check OK (7 entries).

Git: commits `025dd79` (M0 scaffold), `4e3f3dc` (memory docs). **The M1 work is uncommitted** until the owner asks. Author identity is not configured in git (one-off identity used for commits).

## Next steps (in order)

1. Commit M1 (when the owner asks).
2. **Verify on a Docker host:** `./install.sh`, `docker compose up -d --build`, read the setup token from `docker compose logs api`, run both TLS modes. This exercises real Postgres/Redis, `pnpm deploy`, the Caddy image and the `/api` proxy. Fix whatever breaks.
3. **M0 remainder:** CI (lint, test, `pnpm audit`, Trivy).
4. **M2:** servers, channels, roles (permission engine already exists in `packages/shared`), Socket.IO realtime with Redis adapter, messages stored with `Keyring`, typing/presence/unread. Add `/socket.io` route to the Caddyfile.
5. Open design item for M3: re-index job after master-key rotation (see Known issues).

## Known issues / unverified

- LiveKit uses `network_mode: host`, so its signaling port 7880 may be reachable directly and bypass Caddy. Bind it to the Docker gateway or firewall it, then test on Docker.
- Caddy reaches LiveKit via `host.docker.internal:7880` (`extra_hosts: host-gateway`); unverified. LiveKit is not used by the app yet (M5).
- `use_external_ip` in livekit.yaml is set by mode in `install.sh`; LAN mode may also need an explicit `node_ip`.
- Docker image tags are pinned by tag, not yet by digest.
- `Keyring.blindIndex` derives its key from the *current* master key, so rotating the master key requires re-indexing search tokens (message bodies stay readable). Design the re-index job in M3 (see ADR-006).
- Config loads one master key (id 0) only; multi-key rotation needs config support before the first rotation (`Keyring` itself supports it).
- `must_change_password` column exists but is not enforced anywhere yet.
- No account deletion yet (needs the retention rules from open question 6).
- Sessions TTL in Redis relies on the KV clock; the absolute timeout is checked in app code with `ctx.now`/`SessionService.now`.
- `RedisKV.incr` sets the TTL in a second command (repaired on the next call if a crash happens between them).
- Web dev: the dev API prints `http://localhost:5173/setup`; `PUBLIC_ORIGIN` must match the browser origin or every POST fails with `bad_origin`.
- Screenshots in the in-app browser were sometimes blank/stale; `read_page`, `find` and `get_page_text` were reliable.

## Open questions for the owner (from PLAN.md section 10)

1. Domain name? Public VPS, LAN/VPN, or both?
2. VPS specs (CPU, RAM, bandwidth)?
3. Default language: English or Persian? Persian-first branding? (UI currently follows the browser language, English fallback.)
4. Who can create servers: everyone, or admins/approved users?
5. Can platform admins delete users' messages for abuse, or only suspend accounts?
6. Message retention limit (auto-delete after N months)? (also needed to design account deletion)
7. E2EE for DMs on the roadmap after v1?
8. Enable ClamAV scanning if RAM allows?

## Environment notes

- Windows 11, PowerShell/Git Bash. Node v24.20.0. pnpm is **not** installed globally: use `corepack pnpm@9.15.4 <cmd>`. Docker, Postgres and Redis are **not** installed.
- Run all tests: `corepack pnpm@9.15.4 -r test`; typecheck: `corepack pnpm@9.15.4 -r lint`; web build: `corepack pnpm@9.15.4 --filter @kenareham/web build`.
- Dev servers (no Docker needed, embedded in-memory Postgres, data lost on restart): use `.claude/launch.json` (`kenareham-api` on :3000, `kenareham-web` on :5173). The setup token is printed in the API log on every start while no user exists.
- Test accounts used in manual runs were created in the in-memory dev DB only and are gone after restart.
