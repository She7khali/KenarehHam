# Changelog

Format: see [docs/VERSIONING.md](docs/VERSIONING.md). Each line is `[Light|Medium|Heavy] Type: change (files)`.
Newest first. Current version: **0.1.0**.

## [Unreleased]

- [Light] Docs: add the project memory system: `CLAUDE.md`, `docs/{README,STATUS,STRUCTURE,ARCHITECTURE,DECISIONS,VERSIONING,PLAN}.md`, this changelog.
- [Light] Added: `scripts/bump-version.mjs` keeps all package versions in sync (`pnpm version:bump` script in root `package.json`).

## [0.1.0] - 2026-10-11 (commit 025dd79)

Milestone 0 (foundations), partly complete. Summary weight: Medium (first release).

- [Medium] Added: pnpm monorepo (`apps/api`, `packages/shared`) with TypeScript base config (files: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`).
- [Medium] Added: Discord-style permission bitfield and `computePermissions` engine, 7 tests (files: `packages/shared/src/permissions.ts`).
- [Medium] Added: Persian-aware search normalization and tokenizer, 3 tests (files: `packages/shared/src/search-normalize.ts`).
- [Medium] Security: `Keyring` envelope encryption (AES-256-GCM, HKDF per purpose, AAD binding, key rotation) and HMAC blind index, 9 tests (files: `apps/api/src/crypto.ts`).
- [Medium] Added: docker-compose stack with Caddy, Postgres, Redis, LiveKit; hardened containers; internal-only data network (files: `docker-compose.yml`). **Unverified: Docker not installed on dev PC.**
- [Medium] Added: Caddyfile with security headers, CSP, public (Let's Encrypt) and LAN (internal CA) TLS modes (files: `deploy/caddy/Caddyfile`). **Unverified.**
- [Medium] Added: `install.sh` generating secrets, `.env` and `livekit.yaml` (files: `install.sh`, `.env.example`). Syntax checked only. **Unverified.**
- [Light] Fixed: `.gitattributes` forces LF on shell/YAML/Caddyfile so Windows checkouts do not break Linux scripts.
