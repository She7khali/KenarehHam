# Status

Last updated: 2026-10-11 · Version: **0.6.0** (M5 done) · Milestone: **M5 (voice/video) DONE**; next is M6 (client polish), ask the owner before starting.

## M5 summary: voice and video (decisions are ADR-054 to ADR-058)

Voice channels and DM/group calls on the self-hosted LiveKit: microphone, camera, screen share, mute and deafen, device picker, per-room participant cap (platform setting, default 25), server-side mute and disconnect for moderators (MuteMembers), automatic removal when someone loses access (role/overwrite changes, kick, ban, suspension, deleted channel, block, removal from a group), ringing for DM calls. Presence is tracked by the API (heartbeat), so LiveKit needs no webhook. Full list in CHANGELOG [0.6.0].

**Verified against a real LiveKit server (1.13.9, run locally and deleted afterwards):** the browser connected through the dev proxy, LiveKit accepted the token and the granted sources, the real `UpdateParticipant` (server mute) and `RemoveParticipant` (disconnect) calls worked and the UI reacted (lock icon, disconnected notice), DM call ringing and answering, phone layout. **Not verified (needs real devices / a real server):** actual audio and video between two people, camera and screen capture (the browser pane blocks microphone access; the app handled that gracefully), device switching, TURN, behavior behind real firewalls, the Docker/Caddy plumbing (`caddy:8081` listener).

## M4 summary: direct messages (decisions are ADR-048 to ADR-052)

1:1 and group conversations (3 to 10 people) with everything channels have except threads, @everyone and moderation of other people's messages: replies, reactions, edits, mentions, encrypted files, search, reports. Only people who share a server can start a conversation; blocking works both ways without telling the other person. Closing a conversation hides it for you only. The `encryption_mode` column exists; end-to-end encryption ('e2ee') is refused with 501 until it is built after v1 (ADR-030). Platform retention maximum applies to DMs. A friend step (request + accept, platform switch `dmRequiresFriends`, ADR-053) gates starting conversations. Full list in CHANGELOG [0.5.0] and [0.5.1].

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
| Test totals (0.6.0) | API 285, web 33, shared 13 = **331**; `-r lint`, `-r test`, `-r build` clean. |
| M4 direct messages (API + web) | Done. **Verified:** 35 new API tests (privacy, blocking, groups, reports, retention, live events; the stranger-access and block checks were mutation-tested), 6 web tests, and a browser run with scripted users: start from a member profile, live messages and rail badge, group creation, owner controls, block/unblock with retry, report -> admin queue (labelled "Direct message"), Persian RTL, phone layout. |
| M3 rich chat (API): replies, threads, reactions, mentions, uploads, ClamAV client, search, reports, retention jobs | Done. **Verified:** 208 API tests (PGlite, fake clamd, real WebSocket clients). `apps/worker` is not needed yet: jobs run inside the API (ADR-046). |
| M3 rich chat (web) | Done. **Verified:** 27 web tests, type-check, production build (174 kB gzip), manual browser run with a second scripted user (rich text, reply quote, reactions, mention badges, threads, encrypted image upload + lightbox, search + jump, report + admin queue, Persian RTL). |
| Docker: uploads volume, optional `clamav` profile, `./kenareham.sh clamav on/off` | Written; script logic simulated with a fake docker. **Unverified in real Docker** (sharp on alpine, clamav image hardening, volume ownership). |
| M5 voice and video (API + web) | Done, see the M5 summary above for what was and was not verified. 27 new API tests with a fake LiveKit admin client and real token parsing (the Connect check and the "drop people who lost access" logic were mutation-tested). |
| Push notifications, backups | Not started (M6-M7). |

Manual browser run that passed (M2, embedded DB): setup -> create server through the UI -> send message -> second user (script: register with referral code, join by invite, WebSocket) -> live member list + presence -> live message, edit ("(edited)") and delete -> typing indicator -> create channel through the UI -> unread dot while viewing another channel, cleared on open -> role created and a channel made read-only for @everyone through the settings UI, then confirmed enforced by the API (403 for the member, read access kept) -> Persian RTL layout -> light theme -> phone layout with drawer. Bugs found this way and fixed: presence set caused an infinite render loop; mobile drawer left a strip over the chat.

Git: commits `025dd79` (M0), `4e3f3dc` (memory docs), `ab3b0b3` (M1), `a4fb8f5` (M2), `f7df7b6` (0.3.1). `77dc07a` (M3, 0.4.0), `da55cae` (docs audit), `5adddd8` (M4, 0.5.0), `ddfaf27` (friend step, 0.5.1), `0a3de4b` (M5, 0.6.0). The first real-server fixes are in the commit after it.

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

1. **Owner decision:** commit 0.6.0, and confirm before starting M6.
2. **Verify on a real server:** `sudo ./setup-server.sh --domain <domain>` (see `docs/INSTALL.md`), then `./kenareham.sh doctor`; also try `--mode lan`. Exercises real Postgres/Redis, `pnpm deploy`, the Caddy image and the `/api` + `/socket.io` proxying (WebSocket through Caddy is untested).
3. **M0 remainder:** CI (lint, test, `pnpm audit`, Trivy).
4. **M6:** PWA install + push (generic payloads), accessibility pass, code-splitting.
5. **M7:** backups, hardening, release 1.0.

## Known issues / unverified

- First real-server run (Ubuntu VM in VMware, NAT, LAN mode) is in progress: the first run stopped on the dpkg lock held by the unattended updater (fixed in `setup-server.sh`), then Redis failed on a volume permission (fixed in `docker-compose.yml`), then the API could not log in to Postgres because node-postgres ignores a separate password next to a connection string (fixed in `db/client.ts`); all image builds, Caddy (LAN certificate), LiveKit and Postgres started fine. See CHANGELOG [Unreleased]; further results go here. Known gap seen in the LiveKit log: TURN relay ports default to UDP 30000-40000, which the firewall rules do not open (only matters when direct media fails).
- Voice: **real audio/video between two people has not been tested** (see the M5 summary). Test on the real server with two devices: join a voice channel from both, check sound, camera and screen share, then a DM call. If a join hangs for 25 seconds the UDP ports (50000-50100, 3478, TCP 7881) are blocked, the app says so.
- Voice: no push-to-talk, no ringtone for incoming calls (a dialog only), no call history or missed-call notice, no TURN over TLS (UDP 3478 and TCP 7881 only), no end-to-end encrypted media (LiveKit E2EE is a later option), one voice session per person, a call ends for you if the browser tab closes (heartbeat expires after 45 s). Presence lists refresh on events plus a 20 s poll.
- LiveKit uses `network_mode: host`; port 7880 binds all interfaces. On hosts set up with `setup-server.sh` ufw only lets Docker's private ranges reach it; elsewhere block 7880 yourself. Not used by the app until M5.
- Docker image tags are pinned by tag, not by digest. `use_external_ip`/`node_ip` for LAN mode untested.
- `Keyring.blindIndex` derives from the *current* master key: rotating the key requires re-indexing search tokens (ADR-006). Config loads one master key (id 0) only.
- Single API instance only: Socket.IO has no Redis adapter (ADR-035). Add `@socket.io/redis-adapter` before running more than one API process.
- The overwrite UI manages role overwrites only (the API also supports per-member overwrites). Channels inherit category overwrites (ADR-039).
- No ownership transfer for servers; no nicknames UI (`server_members.nickname` exists); owners cannot leave (must delete).
- Direct messages: starting a conversation needs a friendship (platform switch `dmRequiresFriends`, default on); a request needs a shared server. Existing conversations survive an unfriend, and a person who leaves every shared server can still be messaged in an existing conversation. Disabled accounts cannot be messaged. A group can have 10 people at most; only its creator manages it (ownership passes to the longest-standing member when they leave).
- Presence is per server, so the DM view shows no online dots yet.
- Retention for DMs is only the platform maximum (there is no per-conversation setting). Account deletion (not designed) will have to decide what happens to a person's DMs.
- DM unread badges refresh live (`dm.activity`) and every 60 s / on focus as a safety net.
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
