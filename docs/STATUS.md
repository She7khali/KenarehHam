# Status

Last updated: 2026-10-11 · Version: **0.1.0** (+ unreleased docs) · Milestone: **M0 partly complete**

## Current state

| Area | State |
|---|---|
| Monorepo (pnpm workspaces) | Done. Verified (install works via `corepack pnpm@9.15.4`). |
| `packages/shared`: permissions + search normalization | Done. **Verified:** 10 tests pass, typecheck clean. |
| `apps/api/src/crypto.ts`: Keyring encryption + blind index | Done. **Verified:** 9 tests pass, typecheck clean. |
| `docker-compose.yml`, Caddyfile, `install.sh` | Written. **Unverified:** Docker is not installed on the dev PC (`install.sh` only syntax-checked). |
| NestJS API server (no code yet, only `crypto.ts`) | Not started. |
| Web app (`apps/web`) | Not started. |
| Worker (`apps/worker`) | Not started. |
| CI | Not started. |
| Docs memory system | Done (this folder). |

Git: 1 commit (`025dd79`) on `master`; docs/memory files are uncommitted until the owner asks. Author identity is not configured in git (a one-off identity was used for the commit).

## Next steps (in order)

1. **M0 remainder:** `apps/api` NestJS+Fastify skeleton with `/health`, config loader that reads Docker secrets, CI (lint, test, `pnpm audit`, Trivy).
2. **M1:** Prisma schema, Argon2id auth, Redis sessions, first-admin bootstrap token, referral-code register, admin dashboard (referrals, users, audit), `apps/web` shell with login/register.
3. Verify the compose stack on a machine with Docker (public and LAN modes).

## Known issues / unverified

- LiveKit uses `network_mode: host`, so its signaling port 7880 may be reachable directly and bypass Caddy. Bind it to the Docker gateway or firewall it, then test on Docker.
- Caddy reaches LiveKit via `host.docker.internal:7880`. Mapped with `extra_hosts: host-gateway`; unverified.
- `use_external_ip` in livekit.yaml is set by mode in `install.sh`; LAN mode may also need an explicit `node_ip`.
- Docker image tags are pinned by tag, not yet by digest.
- `Keyring.blindIndex` derives its key from the *current* master key, so rotating the master key requires re-indexing search tokens (message bodies stay readable). Design a re-index job in M3 (see ADR-006).

## Open questions for the owner (from PLAN.md section 10)

1. Domain name? Public VPS, LAN/VPN, or both?
2. VPS specs (CPU, RAM, bandwidth)?
3. Default language: English or Persian? Persian-first branding?
4. Who can create servers: everyone, or admins/approved users?
5. Can platform admins delete users' messages for abuse, or only suspend accounts?
6. Message retention limit (auto-delete after N months)?
7. E2EE for DMs on the roadmap after v1?
8. Enable ClamAV scanning if RAM allows?

## Environment notes

- Windows 11, PowerShell/Git Bash. Node v24.20.0. pnpm is **not** installed globally: use `corepack pnpm@9.15.4 <cmd>`. Docker is **not** installed.
- Run all tests: `corepack pnpm@9.15.4 -r test`; typecheck: `corepack pnpm@9.15.4 -r lint`.
