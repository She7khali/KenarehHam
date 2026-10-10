# Status

Last updated: 2026-10-11 · Version: **0.3.1** · Milestone: **M2 complete** (M0 remainder: CI still open)

## Current state

| Area | State |
|---|---|
| Monorepo (pnpm workspaces) | Done. `corepack pnpm@9.15.4 ...` |
| `packages/shared`: permissions (+wire helpers), search normalization | Done. **Verified:** 13 tests. |
| `apps/api`: auth, referral registration, setup, admin, audit chain, TOTP | Done (M1). |
| `apps/api`: servers, roles, channels, overwrites, invites, bans, encrypted messages, unread, Socket.IO realtime | Done (M2). **Verified:** 129 API tests total (Postgres semantics via PGlite, real WebSocket clients), type-check, production bundle builds. Revocation logic was mutation-tested. |
| `apps/web`: auth + admin (M1), chat UI, settings, black-and-gold theme (M2) | Done. **Verified:** type-check, 6 tests (locale parity + every used key exists), production build (160 kB gzip), manual two-user browser run. |
| Docker stack: compose, API + Caddy Dockerfiles, Caddyfile | Written. **Unverified:** Docker is not installed on the dev PC. |
| Server scripts: `setup-server.sh`, `install.sh`, `kenareham.sh` (guide: `docs/INSTALL.md`) | Written and tested: `bash -n`, shellcheck, dry-runs on simulated Ubuntu/Debian/Mint/Rocky, simulation with a fake `docker` (healthy, unhealthy, failed build, slow HTTPS, idempotent re-run, doctor/status/token), `install.sh` run for real. **Not yet run on a real server with real Docker.** |
| Real Postgres (node-postgres) and real Redis (`RedisKV`) | **Unverified:** only PGlite and MemoryKV were exercised. |
| CI (lint, test, audit, Trivy) | Not started. |
| Worker (`apps/worker`), uploads, search, threads, reactions, mentions, reports | Not started (M3). |
| DMs, voice/video, push, backups | Not started (M4-M7). |

Manual browser run that passed (M2, embedded DB): setup -> create server through the UI -> send message -> second user (script: register with referral code, join by invite, WebSocket) -> live member list + presence -> live message, edit ("(edited)") and delete -> typing indicator -> create channel through the UI -> unread dot while viewing another channel, cleared on open -> role created and a channel made read-only for @everyone through the settings UI, then confirmed enforced by the API (403 for the member, read access kept) -> Persian RTL layout -> light theme -> phone layout with drawer. Bugs found this way and fixed: presence set caused an infinite render loop; mobile drawer left a strip over the chat.

Git: commits `025dd79` (M0), `4e3f3dc` (memory docs), `ab3b0b3` (M1), `a4fb8f5` (M2). **Category inheritance and the setup scripts (0.3.1) are uncommitted** until the owner asks.

## Owner decisions (answered 2026-10-11; details in DECISIONS ADR-024 to ADR-031)

| Topic | Decision | Where it lands |
|---|---|---|
| Deployment | Public VPS with a domain (LAN mode kept) | install default |
| Size | 4 vCPU / 8 GB, 100-500 users, calls of about 10-25 | limits, ClamAV fits |
| Default language | English | done |
| Who creates servers | Admins + members they approve | done (M2) |
| Look | Black and gold, fancy | done (M2) |
| Moderation | Members report; the reported message goes automatically to an admin review queue; admins never browse content | M3 (reports queue) |
| Retention | Per server; platform owner can force a platform-wide maximum | M3 worker + admin setting |
| E2EE | DMs and group DMs only, chosen at creation, fixed per conversation; none for channels; after v1 | M4 schema needs `encryption_mode` |
| Antivirus | Optional ClamAV; owner sets platform default, per-server override, per-user force | M3 uploads |

## Next steps (in order)

1. **Owner decision:** commit 0.3.1, and confirm before starting M3.
2. **Verify on a real server:** `sudo ./setup-server.sh --domain <domain>` (see `docs/INSTALL.md`), then `./kenareham.sh doctor`; also try `--mode lan`. Exercises real Postgres/Redis, `pnpm deploy`, the Caddy image and the `/api` + `/socket.io` proxying (WebSocket through Caddy is untested).
3. **M0 remainder:** CI (lint, test, `pnpm audit`, Trivy).
4. **M3 (rich chat):** replies, threads, reactions, mentions (+mention counts, rail unread badges), encrypted file uploads (ClamAV policy), blind-index search + re-index job design, message report queue for admins (ADR-028), per-server retention + platform override (worker), edit/delete polish.
5. **M4:** DMs and group DMs (schema with `encryption_mode`), read states.

## Known issues / unverified

- LiveKit uses `network_mode: host`; port 7880 binds all interfaces. On hosts set up with `setup-server.sh` ufw only lets Docker's private ranges reach it; elsewhere block 7880 yourself. Not used by the app until M5.
- Docker image tags are pinned by tag, not by digest. `use_external_ip`/`node_ip` for LAN mode untested.
- `Keyring.blindIndex` derives from the *current* master key: rotating the key requires re-indexing search tokens (ADR-006). Config loads one master key (id 0) only.
- Single API instance only: Socket.IO has no Redis adapter (ADR-035). Add `@socket.io/redis-adapter` before running more than one API process.
- The overwrite UI manages role overwrites only (the API also supports per-member overwrites). Channels inherit category overwrites (ADR-039).
- No ownership transfer for servers; no nicknames UI (`server_members.nickname` exists); owners cannot leave (must delete).
- Voice channels exist as data and show greyed out; they cannot be joined (M5).
- Unread is a dot per channel in the open server only; no mention counts and no rail badges for other servers yet.
- Messages: plain text only (no markdown/links/emoji picker yet), 4000 chars, 10 per 10 s per user.
- Account deletion is not designed yet (needs retention rules); `must_change_password` is not enforced; failed-login attempts are not audited by design.
- Web bundle is one 523 kB chunk (160 kB gzip); code-splitting can wait.
- The seeded category is named "Text channels" in English in the database (not translated).
- The in-app browser's screenshots often lag behind the DOM; `read_page`/`find`/JS queries are reliable.

## Smaller open questions (ask when relevant)

Account-deletion rules, call-size defaults, per-user server limit (currently 10 owned), notification sounds. (Answered: category inheritance = yes.)

## Environment notes

- Shell scripts must stay LF: the editor/Python on Windows write CRLF; after editing `*.sh` run `sed -i 's/\r$//' <file>` (git normalizes on commit via `.gitattributes`, but local `bash` tests break on CRLF). Python edits of scripts should use `newline='\n'`.
- Windows 11, PowerShell/Git Bash. Node v24.20.0. pnpm is **not** installed globally: use `corepack pnpm@9.15.4 <cmd>`. Docker, Postgres and Redis are **not** installed.
- Run all tests: `corepack pnpm@9.15.4 -r test`; typecheck: `-r lint`; builds: `-r build`.
- Dev servers (no Docker, embedded in-memory Postgres, data lost on restart): `.claude/launch.json` (`kenareham-api` :3000, `kenareham-web` :5173). The setup token is printed in the API log while no user exists.
- Manual multi-user tests: the browser pane holds one session, so a second user is simulated with a small Node script (register with a referral code, join by invite, `socket.io-client`); scripts live in the session scratchpad, not in the repo.
- Test accounts exist only in the in-memory dev DB.
