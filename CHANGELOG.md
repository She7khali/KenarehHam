# Changelog

Format: see [docs/VERSIONING.md](docs/VERSIONING.md). Each line is `[Light|Medium|Heavy] Type: change (files)`.
Newest first. Current version: **0.5.1**.

## [Unreleased]

(nothing yet)

## [0.5.1] - 2026-10-11

Friend step before direct messages (owner request), kept inside the 0.5.x band because it completes Milestone 4. Weight: Medium (new capability, automatic additive migration `0004_friends`; behavior change: new conversations now need a friendship by default, switchable by the platform owner). Tests: 304 (API 258, web 33, shared 13), type-check and build clean, plus a browser run (request from a member profile, live rail badge for an incoming request, accept from either side, Message from the friends list, picker lists friends only, admin switch, Persian RTL). The "needs a friendship" check was mutation-tested.

- [Medium] Added: friend requests and friendships: send a request (needs a shared server and no block; asking someone who already asked you accepts), accept, decline, cancel, remove; a block ends a friendship and cancels pending requests; requests are limited to 20 an hour; every failure returns the same `friend_unavailable` (files: `apps/api/src/services/friends.ts`, `http/routes-dms.ts`, `db/schema.ts`, migration `0004_friends.sql`).
- [Medium] Changed: starting a conversation or adding someone to a group now requires a friendship (still the generic `dm_unavailable` otherwise). New platform setting `dmRequiresFriends` (default on; admin Settings page): when off, sharing a server is enough as before. Existing conversations keep working after an unfriend (files: `services/dms.ts`, `services/admin.ts`).
- [Medium] Added: `GET /friends`, `POST /friends/requests`, `POST /friends/requests/:id/accept`, `DELETE /friends/requests/:id`, `DELETE /friends/:id`; `/people` results carry a `relation` (none, friends, pending_out, pending_in); realtime `friend.changed` (files: `http/routes-dms.ts`, `realtime` via `ctx.rt.toUser`).
- [Medium] Added: web: Friends tab in the Direct messages area (add by search, incoming/sent requests, friends with Message and Remove), rail badge counts incoming requests, member profile shows Add friend / Request sent / Accept / Message, the new-message picker lists friends, admin switch (files: `apps/web/src/chat/FriendsPanel.tsx`, `useFriends.ts`, `DmView.tsx`, `Modals.tsx`, `AppShell.tsx`, `pages/admin/AuditAndSettings.tsx`).
- [Light] Added: about 35 UI strings in English and Persian.

## [0.5.0] - 2026-10-11

Milestone 4: direct messages and group conversations. Summary weight: Medium (new capability, automatic additive migration `0003_direct_messages`, nothing for the owner to do by hand). Tests: 289 (API 243, web 33, shared 13), type-check and production build clean, plus a manual browser run with scripted users (start a conversation from a member profile, live messages and rail badge, group creation and owner controls, block/unblock with retry, report to the admin queue, Persian RTL, phone layout). Browser testing found and fixed: composer placeholder said "#name" in a DM, mis-styled radio buttons (global input style), a stale-closure bug when selecting several people at once, a redundant second close button.

- [Medium] Added: direct messages (1:1, unique per pair) and group conversations (3 to 10 people, creator manages, ownership passes on when they leave, deleted with all messages and files when the last person leaves). A conversation is a `channels` row with no server, so replies, reactions, edits, mentions, encrypted attachments, read state and reports work unchanged; threads, @everyone and moderating other people's messages are not available (files: `apps/api/src/services/dms.ts`, `access.ts`, `messages.ts`, `http/routes-dms.ts`, `db/schema.ts`, migration `0003_direct_messages.sql`).
- [Medium] Security: only people who share a server can start a conversation, and "no such user", "disabled", "no shared server" and "blocked" all return the same `dm_unavailable` error; strangers and platform admins get 404 for any conversation; blocking works in both directions and is not revealed to the other person; group names are sealed (AAD `dmname:<id>`); at most 20 new conversations per hour (files: `services/dms.ts`).
- [Medium] Added: `encryption_mode` column on conversations; `'e2ee'` is rejected with 501 `e2ee_not_available` and the UI shows it as "coming later" (ADR-030).
- [Medium] Added: per-conversation search (`GET /dms/:id/search`), people search limited to people you share a server with (`GET /people`), block list (`/me/blocks`), close conversation (hide for yourself; a new message brings it back) (files: `services/search.ts`, `routes-dms.ts`).
- [Medium] Added: realtime `dm.activity` and `dm.changed` events, `Realtime.revalidateChannel` so a person removed from a group stops receiving messages immediately (files: `realtime.ts`, `realtime-types.ts`).
- [Medium] Changed: reports can be about direct messages (report has no server; admin queue shows "Direct message"); the platform retention maximum also purges direct messages (files: `services/reports.ts`, `jobs.ts`). `runRetention` now also returns `dmMessages`.
- [Medium] Added: web: "Direct messages" button with unread badge in the rail, conversation list, new message / group dialog with a people picker, details panel (people, rename, add, remove, leave, block, close), message button in the member profile, blocked-people list in Account, DM-aware chat view, composer, search and reports (files: `apps/web/src/chat/DmView.tsx`, `dm.ts`, `ChatView.tsx`, `Composer.tsx`, `SearchPanel.tsx`, `AppShell.tsx`, `pages/Account.tsx`, `pages/admin/Reports.tsx`).
- [Light] Added: about 60 UI strings in English and Persian (files: `locales/*.json`).
- [Light] Fixed: radio buttons inherited the full-width text-input style (files: `styles.css`); `dir="auto"` already set on message text applies to DMs too.
- [Light] Docs: consistency audit of all memory files against the code after M3: STRUCTURE (version, file and table lists, test counts), ARCHITECTURE (diagram, security table, data model, flows), API (admin routes are POST, event payloads, settings, audit actions), DECISIONS (worker wording), STATUS, INSTALL (section order), and the 0.4.0 weight tags (Heavy was wrongly used for ordinary features).

## [0.4.0] - 2026-10-11

Milestone 3: rich chat. Summary weight: Medium (new capabilities, automatic additive migration, no manual action for the owner; VERSIONING reserves Heavy for breaking changes). Tests: 248 (API 208, web 27, shared 13), type-check and production build clean, plus a manual browser run with a second scripted user (rich text, reply quote, reactions, mention badges, threads, encrypted upload + lightbox, search + jump to message, report -> admin queue, Persian RTL). Browser testing found and fixed two display bugs (raw markdown in reply quotes; English text in RTL put its trailing "?" at the wrong end).

- [Medium] Added: replies (quote preview), threads (side panel; thread messages leave the channel timeline and unread), mentions (`@username`, `@everyone` needs MentionEveryone; only users who can see the channel get a mention row; per-channel counts, `mention` socket event, rail badges), reactions (live delta events, max 20 distinct per message) (files: `apps/api/src/services/messages.ts`, `reactions.ts`, `threads.ts`, `lib/content.ts`, migration `0002_rich_chat.sql`).
- [Medium] Security: encrypted uploads: per-file random key wrapped by the Keyring, blobs encrypted on disk, filenames sealed, images re-encoded with sharp (EXIF stripped, encrypted webp thumbnail), magic-byte sniffing, non-images always served as a download with nosniff + CSP sandbox, served only after a permission check, unattached uploads garbage-collected after 1 h (files: `services/uploads.ts`, `attachments.ts`, `storage.ts`).
- [Medium] Security: optional ClamAV (clamd INSTREAM client). A scan is required if the platform setting, the server flag or the user flag is set; scanner down -> 503, infected -> 422 + audit entry (files: `scanner.ts`, `services/uploads.ts`, `admin.ts`).
- [Medium] Added: search over encrypted messages with blind-index tokens per channel (whole-word AND, Persian normalization), only channels the caller can read; `reindexAll` for key rotation (files: `services/search.ts`).
- [Medium] Added: message reports (ADR-028): sealed snapshot of the single reported message, one per reporter and message, 5/hour, admin queue shows metadata only, opening a report is audited, actions dismiss / delete / suspend / both, realtime `report.new` (files: `services/reports.ts`, `routes-admin.ts`, `pages/admin/Reports.tsx`).
- [Medium] Added: retention (per server, effective = min(server, platform max)) and hourly in-API maintenance jobs: retention purge, upload and orphan GC, old-report purge, KV lock (files: `apps/api/src/jobs.ts`).
- [Medium] Added: admin settings for upload limit, scanning, platform retention; per-server retention + scan switches; per-user force-scan (files: `services/admin.ts`, `pages/admin/*`, `ServerSettings.tsx`).
- [Medium] Added: chat UI: markdown-lite renderer (code, bold, italic, strike, http(s) links, mentions; no raw HTML), composer with attachments (drag/drop/paste), reply bar, @mention autocomplete, emoji picker, reactions, thread panel, search panel with jump-to-message, report dialog, image lightbox, sidebar and rail badges (files: `apps/web/src/chat/*`).
- [Medium] Added: about 150 UI strings in English and Persian (files: `locales/*.json`).
- [Medium] Added: Docker: `uploads` volume, optional `clamav` compose profile, API memory 768 MB, `./kenareham.sh clamav on|off|status` (files: `docker-compose.yml`, `apps/api/Dockerfile`, `kenareham.sh`). **Unverified in Docker.**
- [Light] Fixed: `PUT /admin/settings {retentionMaxDays:null}` returned 500 (null now deletes the setting row); reply/report quotes render plain text; `dir="auto"` on message text, reply quotes and the composer so mixed English/Persian text lays out correctly in RTL.
- [Light] Changed: usernames `everyone` and `here` are reserved.

## [0.3.1] - 2026-10-11

Category permission inheritance (owner request) and the server setup scripts (owner request). Weight: Medium, kept inside the 0.3.x band because it completes Milestone 2 (VERSIONING: do not enter the next band early). Tests: 148 (API 129, shared 13, web 6) + browser check of the settings UI. Setup scripts: `bash -n`, shellcheck, dry-runs on simulated Ubuntu/Debian/Mint/Rocky, and a full simulation with a fake `docker` (success, unhealthy API, failed build, slow HTTPS, idempotent re-run).

- [Medium] Added: channels inherit their category's permission overwrites. Per role/member the channel's explicit bits win and unset bits are inherited, so an empty row on a channel never cancels the category's rule. Applies to visibility, history, sending, live socket subscriptions (revalidated on change) and the per-channel permissions sent to the UI (files: `apps/api/src/services/access.ts` `mergeOverwrites`/`loadEffectiveOverwrites`, `servers.ts`).
- [Medium] Added: `setup-server.sh`: one command for a fresh Ubuntu/Debian (or other Linux) server: preflight checks, Docker Engine + Compose from the official repository, Docker log rotation, ufw/firewalld rules (SSH port detected and kept open, Docker-network-only rule for LiveKit signaling), fail2ban, unattended security updates (Docker packages excluded), secrets/config via `install.sh`, build + start, health wait, HTTPS check, prints the one-time setup token. Options for domain/mode/unattended/dry-run/skips; idempotent (files: `setup-server.sh`).
- [Medium] Added: `kenareham.sh`: status, logs, up/down/restart, update (with DB backup), token, doctor (secrets, config, health, exposed ports, disk, firewall), backup-db, ca (LAN root certificate) (files: `kenareham.sh`).
- [Medium] Changed: `install.sh` is non-interactive capable (`KENAREHAM_MODE`, `KENAREHAM_DOMAIN`, `KENAREHAM_NODE_IP`, `--if-missing`), writes `node_ip` for LAN mode, and makes secret files readable by the non-root API container while the directory stays private (700). Previously the API container could not have read mode-600 secrets (files: `install.sh`).
- [Light] Added: `docs/INSTALL.md` (guide, options, LAN mode, troubleshooting).
- [Light] Changed: settings UI lists channels grouped by category; the permission editor is available for categories; explanatory notes (EN/FA) for inheritance (files: `apps/web/src/chat/ServerSettings.tsx`, `locales/*.json`).
- [Light] Fixed: shell scripts are kept LF (`.gitattributes` already enforces it); scripts get the executable bit in git.

## [0.3.0] - 2026-10-11

Milestone 2: servers, channels, roles and permissions, encrypted realtime text chat, typing, presence, unread markers, and the black-and-gold redesign. Summary weight: Medium. Tests: 134 (API 115, shared 13, web 6) plus a manual two-user browser run (live messages/edit/delete, typing, presence, unread dots, role + channel-override UI enforced by the server, Persian RTL, light theme, phone layout). Browser testing found and fixed two bugs (presence render loop, mobile drawer overflow).

- [Medium] Added: servers with members, roles (permission bitfields, positions, @everyone), categories/text/voice channels, per-channel permission overwrites, server invites (separate from platform referral codes), kick/ban/unban, leave/delete server (files: `apps/api/src/services/servers.ts`, `access.ts`, `http/routes-servers.ts`, `db/schema.ts`, migration `0001_servers_and_messages.sql`).
- [Medium] Security: central authorization (`services/access.ts`): one place computes a member's rights from roles + overwrites (reuses `computePermissions`); non-members get 404 (existence hidden); suspended servers blocked; role hierarchy rules (cannot grant what you lack, cannot touch roles/members at or above you, owner outranks all), role reordering.
- [Medium] Security: messages stored encrypted (AES-256-GCM via `Keyring`, AAD `msg:<id>`), hard-deleted on delete; 10 messages / 10 s per-user limit; history/read/send/delete each permission-checked (files: `services/messages.ts`).
- [Medium] Added: Socket.IO realtime on the same HTTP server and session cookie: message new/update/delete, typing, presence, server/membership change events; sockets can only join channels they may read and lose access when roles, overwrites, bans or kicks change; Origin check on upgrade; sockets die when their session is revoked; per-socket flood guard (files: `apps/api/src/realtime.ts`, `realtime-types.ts`).
- [Medium] Added: unread tracking (per-user read state, last message id per channel), `can_create_servers` switch (admins/owner always can; members need an admin to enable), admin Servers page with suspend/restore (files: `services/admin.ts`, `http/routes-admin.ts`).
- [Medium] Added: chat UI: server rail, channel sidebar with unread dots, message list with paging/optimistic send/edit/delete/typing indicator, members panel with presence, create/join/invite/member modals, server settings (overview, roles + permission editor + reordering, channels + overwrite editor, invites, bans), invite landing page `/join/<code>` (files: `apps/web/src/chat/*`, `pages/Home.tsx`, `pages/admin/Servers.tsx`).
- [Medium] Changed: black-and-gold theme (Cinzel headings, Inter + Vazirmatn self-hosted fonts), ivory-and-gold light theme, responsive drawer layout for phones, RTL-safe logical CSS (files: `apps/web/src/styles.css`, `main.tsx`, `components/ui.tsx`).
- [Medium] Added: about 150 new UI strings in English and Persian; tests that every `t('key')` used in the source exists and that both languages stay in sync (files: `locales/*.json`, `i18n-usage.test.ts`).
- [Light] Added: permission wire helpers (`permsToString`, `parsePerms`, `permissionNames`, `PERMISSION_GROUPS`, `CHANNEL_PERMS`) shared by API and web (files: `packages/shared/src/permissions.ts`).
- [Light] Changed: default UI language is now always English unless the user picked another (owner decision) (files: `apps/web/src/i18n.ts`).
- [Light] Changed: Caddy proxies `/socket.io/*` (WebSocket); Vite dev proxy forwards WebSockets; the Caddy image build copies `packages/shared` (files: `deploy/caddy/Caddyfile`, `deploy/caddy/Dockerfile`, `apps/web/vite.config.ts`). **Unverified in Docker.**
- [Light] Docs: recorded the owner's answers to all open questions as ADR-024 to ADR-031; STATUS decisions table; PLAN section 10 marked answered.
- [Light] Fixed: presence update loop that froze the chat view ("Maximum update depth exceeded") (files: `apps/web/src/socket.tsx`); mobile drawer left a 50px strip over the chat (files: `styles.css`).

## [0.2.0] - 2026-10-11

Milestone 1: authentication, referral-code registration, first-admin setup, admin dashboard, web app shell. Summary weight: Medium. API: 64 tests, web: 3 tests, shared: 10 tests, all passing; the app was also driven end to end in a browser (setup, referral code, register, 2FA, recovery code, sign-out, admin pages, Persian RTL).

- [Medium] Added: API server on Fastify 5 + zod: app factory, security hooks (global per-IP flood limit, Origin/Sec-Fetch-Site CSRF check, helmet, `Cache-Control: no-store`, redacted logs), central error handler (files: `apps/api/src/app.ts`, `main.ts`, `bootstrap.ts`, `config.ts`, `context.ts`, `http/*`).
- [Medium] Added: Drizzle ORM schema + generated migration for users, referral_codes, referral_uses, password_resets, settings, audit_log; PGlite (embedded Postgres) for dev/tests, node-postgres in production (files: `apps/api/src/db/*`, `apps/api/drizzle/`).
- [Medium] Security: Argon2id password hashing (OWASP parameters), opaque Redis/memory sessions with hashed secrets, sliding idle + absolute timeouts, device list and revocation, `__Host-` `HttpOnly` `SameSite=Strict` cookie (files: `security/password.ts`, `security/sessions.ts`, `http/guards.ts`).
- [Medium] Security: login brute-force limits with three independent counters (user+IP, user, IP), referral-code-guess and setup-token limits, dummy hash for unknown users to equalize timing (files: `security/rate-limit.ts`, `services/auth.ts`).
- [Medium] Security: TOTP two-step verification (RFC 6238, own implementation tested against RFC vectors), replay protection, secret sealed with `Keyring`, 8 hashed single-use recovery codes (files: `security/totp.ts`, `services/auth.ts`).
- [Medium] Added: referral-code registration with an atomic single-statement claim (race-safe), expiry, revoke, max uses, usage history, bulk create up to 50; registration on/off switch (files: `services/auth.ts`, `services/admin.ts`).
- [Medium] Added: first-admin bootstrap through a one-time token printed in the server log; creates the `owner` account once (files: `services/setup.ts`).
- [Medium] Added: admin-issued single-use password-reset codes (24 h) so no email is needed; change-password revokes other sessions (files: `services/admin.ts`, `services/auth.ts`).
- [Medium] Security: tamper-evident hash-chained audit log with advisory-lock serialized writes and a verify endpoint; role hierarchy owner > admin > user enforced server-side (files: `audit.ts`, `services/admin.ts`).
- [Medium] Added: admin API (overview, referrals, users list/search/pagination, user detail, disable/enable, force logout, reset password/2FA, role change, audit, settings) (files: `http/routes-admin.ts`).
- [Medium] Added: web app (React 19 + Vite + TanStack Query + react-router): setup, login (with 2FA/recovery), register (invite links prefill the code), reset password, home, account (profile, password, 2FA with QR, sessions, theme), admin dashboard (overview, referrals, users, audit with integrity check, settings) (files: `apps/web/src/**`).
- [Medium] Added: English and Persian UI with RTL, dark/light themes, locale-key parity tests (files: `apps/web/src/i18n.ts`, `locales/*.json`, `i18n.test.ts`).
- [Medium] Added: production Dockerfiles (API; Caddy image carrying the built web app), `api` service in compose, Caddy routes `/api/*` and SPA fallback (files: `apps/api/Dockerfile`, `deploy/caddy/Dockerfile`, `docker-compose.yml`, `deploy/caddy/Caddyfile`, `.dockerignore`). **Unverified: Docker not installed on dev PC.**
- [Light] Changed: `install.sh` no longer generates an unused `session_secret` and prints how to read the setup token (files: `install.sh`).
- [Light] Added: `.claude/launch.json` dev-server configs; `scripts/bump-version.mjs` + `version:bump` script; project memory system `CLAUDE.md`, `docs/*`, this changelog (docs-only, shipped earlier in `4e3f3dc`).
- [Light] Fixed: sign-out left a stale user in the query cache and bounced `/login` back to `/` (found during browser testing) (files: `apps/web/src/auth.tsx`).

Plan deviations (see DECISIONS ADR-014 to ADR-016): Drizzle instead of Prisma, plain Fastify + zod instead of NestJS, hand-written CSS instead of Tailwind.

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
