# Status

Last updated: 2026-10-11 · Version: **0.4.0** (M3 done, committed `77dc07a`) · Milestone: **M3 (rich chat) DONE**; next is M4 (DMs), ask the owner before starting.

## M3 summary (design decisions are ADR-041 to ADR-047)

Replies, threads, mentions (+ rail badges), reactions, encrypted uploads (image re-encode, optional ClamAV), blind-index search, message reports to an admin queue, per-server retention + platform maximum, in-API maintenance jobs. Full list in CHANGELOG [0.4.0].

## Current state

| Area | State |
|---|---|
| Monorepo (pnpm workspaces) | Done. `corepack pnpm@9.15.4 ...` |
| `packages/shared`: permissions (+wire helpers), search normalization | Done. **Verified:** 13 tests. |
| `apps/api`: auth, referral registration, setup, admin, audit chain, TOTP | Done (M1). |
| `apps/api`: servers, roles, channels, overwrites, invites, bans, encrypted messages, unread, Socket.IO realtime | Done (M2). **Verified:** Postgres semantics via PGlite, real WebSocket clients, type-check, production bundle builds. Revocation logic was mutation-tested. |
| `apps/web`: auth + admin (M1), chat UI, settings, black-and-gold theme (M2) | Done. **Verified:** manual two-user browser run, Persian RTL, light theme, phone layout (M2). |
| Docker stack: compose (incl. `uploads` volume, optional `clamav` profile), API + Caddy Dockerfiles, Caddyfile | Written. **Unverified:** Docker is not installed on the dev PC. |
| Server scripts: `setup-server.sh`, `install.sh`, `kenareham.sh` (guide: `docs/INSTALL.md`) | Written and tested: `bash -n`, shellcheck, dry-runs on simulated Ubuntu/Debian/Mint/Rocky, simulation with a fake `docker` (healthy, unhealthy, failed build, slow HTTPS, idempotent re-run, doctor/status/token), `install.sh` run for real. **Not yet run on a real server with real Docker.** |
| Real Postgres (node-postgres) and real Redis (`RedisKV`) | **Unverified:** only PGlite and MemoryKV were exercised. |
| CI (lint, test, audit, Trivy) | Not started. |
| Test totals (0.4.0) | API 208, web 27, shared 13 = **248**; `-r lint`, `-r test`, `-r build` clean. |
| M3 rich chat (API): replies, threads, reactions, mentions, uploads, ClamAV client, search, reports, retention jobs | Done. **Verified:** 208 API tests (PGlite, fake clamd, real WebSocket clients). `apps/worker` is not needed yet: jobs run inside the API (ADR-046). |
| M3 rich chat (web) | Done. **Verified:** 27 web tests, type-check, production build (174 kB gzip), manual browser run with a second scripted user (rich text, reply quote, reactions, mention badges, threads, encrypted image upload + lightbox, search + jump, report + admin queue, Persian RTL). |
| Docker: uploads volume, optional `clamav` profile, `./kenareham.sh clamav on/off` | Written; script logic simulated with a fake docker. **Unverified in real Docker** (sharp on alpine, clamav image hardening, volume ownership). |
| DMs, voice/video, push, backups | Not started (M4-M7). |

Manual browser run that passed (M2, embedded DB): setup -> create server through the UI -> send message -> second user (script: register with referral code, join by invite, WebSocket) -> live member list + presence -> live message, edit ("(edited)") and delete -> typing indicator -> create channel through the UI -> unread dot while viewing another channel, cleared on open -> role created and a channel made read-only for @everyone through the settings UI, then confirmed enforced by the API (403 for the member, read access kept) -> Persian RTL layout -> light theme -> phone layout with drawer. Bugs found this way and fixed: presence set caused an infinite render loop; mobile drawer left a strip over the chat.

Git: commits `025dd79` (M0), `4e3f3dc` (memory docs), `ab3b0b3` (M1), `a4fb8f5` (M2), `f7df7b6` (0.3.1). `77dc07a` (M3, 0.4.0).

## Owner decisions (answered 2026-10-11; details in DECISIONS ADR-024 to ADR-031)

| Topic | Decision | Where it lands |
|---|---|---|
| Deployment | Public VPS with a domain (LAN mode kept) | install default |
| Size | 4 vCPU / 8 GB, 100-500 users, calls of about 10-25 | limits, ClamAV fits |
| Default language | English | done |
| Who creates servers | Admins + members they approve | done (M2) |
| Look | Black and gold, fancy | done (M2) |
| Moderation | Members report; the reported message goes automatically to an admin review queue; admins never browse content | done (M3, ADR-047) |
| Retention | Per server; platform owner can force a platform-wide maximum | done (M3: per-server setting, platform maximum, hourly job in the API, ADR-046) |
| E2EE | DMs and group DMs only, chosen at creation, fixed per conversation; none for channels; after v1 | M4 schema needs `encryption_mode` |
| Antivirus | Optional ClamAV; owner sets platform default, per-server override, per-user force | done (M3, ADR-044); service unverified in Docker |

## Next steps (in order)

1. **Owner decision:** confirm before starting M4.
2. **Verify on a real server:** `sudo ./setup-server.sh --domain <domain>` (see `docs/INSTALL.md`), then `./kenareham.sh doctor`; also try `--mode lan`. Exercises real Postgres/Redis, `pnpm deploy`, the Caddy image and the `/api` + `/socket.io` proxying (WebSocket through Caddy is untested).
3. **M0 remainder:** CI (lint, test, `pnpm audit`, Trivy).
4. **M4:** DMs and group DMs with `encryption_mode` (E2EE chosen at creation, ADR-030), read states, DM unread/mentions in the rail.
5. **M5:** LiveKit voice/video.

## Known issues / unverified

- LiveKit uses `network_mode: host`; port 7880 binds all interfaces. On hosts set up with `setup-server.sh` ufw only lets Docker's private ranges reach it; elsewhere block 7880 yourself. Not used by the app until M5.
- Docker image tags are pinned by tag, not by digest. `use_external_ip`/`node_ip` for LAN mode untested.
- `Keyring.blindIndex` derives from the *current* master key: rotating the key requires re-indexing search tokens (ADR-006). Config loads one master key (id 0) only.
- Single API instance only: Socket.IO has no Redis adapter (ADR-035). Add `@socket.io/redis-adapter` before running more than one API process.
- The overwrite UI manages role overwrites only (the API also supports per-member overwrites). Channels inherit category overwrites (ADR-039).
- No ownership transfer for servers; no nicknames UI (`server_members.nickname` exists); owners cannot leave (must delete).
- Voice channels exist as data and show greyed out; they cannot be joined (M5).
- Rail unread dot for servers you are not viewing refreshes every 60 s and on window focus; mention counts are live (`mention` event).
- Edits to a thread's parent message are not live in an open thread panel.
- Reports are visible to platform admins only (not server moderators). Uploads are not included in `backup-db` (they live in the `uploads` volume, encrypted).
- Search is whole-word only (blind index, ADR-006); attachment names are not searchable.
- Messages: 4000 chars, 10 per 10 s per user; reactions max 20 distinct emoji per message.
- Optional ClamAV: scan-required uploads are refused (503) while the scanner is down.
- Account deletion is not designed yet (needs retention rules); `must_change_password` is not enforced; failed-login attempts are not audited by design.
- Web bundle is one 573 kB chunk (174 kB gzip); code-splitting in M6.
- The seeded category is named "Text channels" in English in the database (not translated).
- The in-app browser's screenshots often lag behind the DOM; `read_page`/`find`/JS queries are reliable.

## Smaller open questions (ask when relevant)

Account-deletion rules, whether server moderators (not only platform admins) should see reports, call-size defaults, per-user server limit (currently 10 owned), notification sounds. (Answered: category inheritance = yes.)

## Environment notes

- Shell scripts must stay LF: the editor/Python on Windows write CRLF; after editing `*.sh` run `sed -i 's/\r$//' <file>` (git normalizes on commit via `.gitattributes`, but local `bash` tests break on CRLF). Python edits of scripts should use `newline='\n'`.
- Windows 11, PowerShell/Git Bash. Node v24.20.0. pnpm is **not** installed globally: use `corepack pnpm@9.15.4 <cmd>`. Docker, Postgres and Redis are **not** installed.
- Run all tests: `corepack pnpm@9.15.4 -r test`; typecheck: `-r lint`; builds: `-r build`.
- Dev servers (no Docker, embedded in-memory Postgres, data lost on restart): `.claude/launch.json` (`kenareham-api` :3000, `kenareham-web` :5173). The setup token is printed in the API log while no user exists.
- Manual multi-user tests: the browser pane holds one session, so a second user is simulated with a small Node script (register with a referral code, join by invite, `socket.io-client`); scripts live in the session scratchpad, not in the repo.
- Test accounts exist only in the in-memory dev DB.
