# Architecture

Design (from the approved plan, with deviations in DECISIONS ADR-014 to ADR-016). Items marked **[built]** exist in code and are tested, **[unverified]** are written but never run on a Docker host, everything else is planned.

## Services

```
Internet / LAN
     |
  Caddy :80/:443  [unverified]  TLS: Let's Encrypt (public) | internal CA (lan)
     |-- /                -> static React build (inside the caddy image) [built, unverified in Docker]
     |-- /api             -> api (Fastify 5 + zod + Drizzle)             [built]
     |-- /socket.io       -> api (Socket.IO realtime)                    [built, unverified through Caddy]
     '-- /rtc             -> livekit :7880 (host network)           [built, tested locally against LiveKit 1.13.9; unverified in Docker]
     (internal only, never published) :8081 -> livekit RoomService UpdateParticipant/RemoveParticipant, for the API

 Docker network "internal" (internal: true, nothing published)
   postgres 16   data                                              [unverified]
   redis 7       sessions, rate limits, job locks (no pub/sub yet, ADR-035) [unverified]
   api           auth, admin, chat, uploads, search, reports, hourly jobs [built, unverified in Docker]
   uploads       volume with encrypted attachment blobs (mounted in api)   [built, unverified in Docker]
   worker        jobs                                               (planned)
   clamav        optional upload scanning (compose profile `clamav`)  [built, unverified in Docker]
   backup        scheduled age-encrypted dumps                     (planned)
 LiveKit: network_mode host, media ports published (UDP 50000-50100, TCP 7881, TURN 3478 with relay range UDP 50200-50300)
```

Published ports: 80, 443 (Caddy), LiveKit media/TURN. Postgres, Redis, API are never published.

## Modes

`KENAREHAM_MODE=public` (domain + Let's Encrypt) or `lan` (Caddy `tls internal`, root CA exported to devices). Set by `install.sh`, stored in `.env`. HTTPS is mandatory in both (browsers need a secure context for camera/mic).

## Security design

| Layer | Design | State |
|---|---|---|
| Transport | HTTPS only, HSTS, CSP, frame deny, no CDN/third-party | Caddyfile [unverified]; API refuses to start in production without https origin, secure cookie, DB, Redis, master key **[built]** |
| CSRF | SameSite=Strict + Origin / Sec-Fetch-Site check on unsafe methods | **[built]** |
| Abuse limits | Global 600 req/min/IP; login: user+IP 5 per 15 min, user 30/h, IP 40/15 min; referral guesses 10/h/IP; reset codes 10/h/IP + 5/h/user; setup token 10/h/IP | **[built]** |
| Passwords | Argon2id (`@node-rs/argon2`, 19 MiB / t=2 / p=1), min 10 chars, no username inside, dummy hash for unknown users | **[built]** |
| Sessions | Opaque `<sid>.<secret>`, only a hash of the secret stored in Redis, `__Host-` `HttpOnly; Secure; SameSite=Strict`, revocable, idle 7 d sliding + absolute 30 d | **[built]** |
| 2FA | TOTP (own RFC 6238 code), replay-protected, secret sealed by Keyring, 8 hashed single-use recovery codes; passkeys v1.1 | **[built]** |
| Message bodies | AES-256-GCM per message, AAD = row id, key from HKDF(master, purpose) | **[built]** `Keyring` |
| Key management | Master key from Docker secret (`MASTER_KEY_FILE`); key id byte allows rotation (`needsRotation`) | **[built]** (single key loaded; rotation tooling planned) |
| Search | HMAC blind index per (channel, normalized word); exact word match only | **[built]** (`search_tokens`, M3) |
| Attachments | Per-file key wrapped by master key (purpose `key-wrap`, AAD `att-key:<id>`), encrypted blobs, sealed names, image re-encode, magic-byte sniffing, optional ClamAV; served only via API after permission check | **[built]** (M3) |
| Authorization | One permission engine used by REST and WebSocket handlers | **[built]** `computePermissions` |
| Admin | Can manage accounts, **cannot read message content**; role hierarchy owner > admin > user; all actions in a hash-chained audit log | **[built]**; the only content an admin ever sees is a reported message (sealed snapshot, opening it is audited) |
| Containers | non-root, `cap_drop ALL`, `no-new-privileges`, internal network, resource limits | partly in compose [unverified] |
| Push | Generic payloads only (push relay is a third party) | planned (M6) |

### Ciphertext wire format (`apps/api/src/crypto.ts`)

`base64url( version(1) | keyId(1) | nonce(12) | tag(16) | ciphertext )`. `version` is currently `1`. Changing this format is a Heavy change (see VERSIONING.md).

Purposes derived from the master key via HKDF-SHA256: `messages`, `search-index`, `key-wrap`. Different data types share a purpose but are bound by AAD: `msg:<id>` (messages), `att:<id>` (attachment names), `report:<id>` (report snapshots) all use `messages`; `att-key:<id>`, `totp:<userId>` use `key-wrap`.

### Permissions (`packages/shared/src/permissions.ts`)

Bigint bitfield (19 flags: ViewChannel ... Administrator). Evaluation order: owner -> base (@everyone | roles) -> Administrator bypass -> @everyone overwrite -> role overwrites (combined) -> member overwrite. If a channel context has no ViewChannel, the result is `0n`.

## Data model (Drizzle/PostgreSQL; 31 tables built: users, referral_codes, referral_uses, password_resets, settings, audit_log, servers, server_members, roles, member_roles, channels, channel_overwrites, server_invites, server_bans, messages, read_states, message_reactions, message_mentions, threads, attachments, search_tokens, reports, dm_participants, user_blocks, friendships, push_subscriptions, stat_days, e2ee_identities, e2ee_channel_keys, polls, poll_votes)

`User`, `ReferralCode`, `ReferralUse`, `Server`, `ServerMember`, `Role`, `Channel` (text|voice|category), `PermissionOverwrite`, `ServerInvite`, `Message` (`content_enc`, `reply_to`, `thread_id`, `edited_at`, `deleted_at`), `SearchToken`, `Thread`, `Attachment`, `Reaction`, `Mention`, `DmChannel`, `DmParticipant`, `ReadState`, `PushSubscription`, `AuditLog`, `Setting`. Sessions live in Redis. IDs are time-sortable (ULID/snowflake).

Referral codes (join the platform, admin-made) are separate from server invites (join one server).

## Key flows (register, first admin, password recovery, send message are built; voice/video planned)

- **Register:** username + password + display name + referral code -> atomic code validation (not expired, uses left, not revoked) -> create user -> log `ReferralUse`.
- **First admin:** one-time setup token printed at first start (or CLI); no default password.
- **Send message:** `POST /channels/:id/messages` -> permission check -> normalize + tokenize -> seal body (AAD `msg:<id>`) + blind-index tokens + mention rows -> insert -> emit `message.new` to the channel room (in-process Socket.IO; Redis fan-out only when a second API instance is needed, ADR-035).
- **Voice/video (built, see "Voice and video" below):** client asks API -> permission check (`Connect`/`Speak`/`Video`) -> API mints short-lived LiveKit token -> client connects via `/rtc`. One voice channel = one LiveKit room; DM calls use ad-hoc rooms.
- **Password recovery (no email):** admin-issued single-use reset code, or user recovery codes.

## Capacity target

100-500 users, one VPS (guess: 4 vCPU / 8 GB / 80 GB SSD), voice/video groups about 10-25. To be confirmed by the owner.

## Authentication and admin design (built in M1)

- **Process:** `main.ts` -> `loadConfig` -> `createRuntime` (db, kv, keyring, sessions, hasher) -> `buildApp` -> `initSetupToken`. All services take an `AppContext` (`context.ts`) so tests can inject an embedded DB and in-memory KV with a controllable clock (`ctx.now`).
- **Databases:** production = node-postgres pool (`DATABASE_URL` + `DB_PASSWORD_FILE`); dev/tests = PGlite when `DATABASE_URL` is unset (refused in production). Migrations are plain SQL from drizzle-kit, applied at startup (`migrate()`).
- **KV:** `KV` interface (get/set/del/incr/ttl/expire/sets). `RedisKV` in production (`REDIS_URL` + `REDIS_PASSWORD_FILE`), `MemoryKV` otherwise. Keys: `sess:<sid>`, `user-sess:<userId>`, `2fa:<challenge>`, `totp-pending:<userId>`, `totp-used:<userId>:<step>`, `rl:*` counters.
- **Registration atomicity:** one `UPDATE referral_codes SET uses=uses+1 WHERE code=? AND not revoked AND not expired AND uses<max_uses RETURNING id` inside the same transaction that inserts the user, `referral_uses` and the audit row. A taken username rolls the whole transaction back, so the code is not consumed.
- **Audit chain:** `hash = sha256(prevHash | id | at | actor | action | targetType | targetId | stableJSON(meta))`, writes serialized with `pg_advisory_xact_lock(7001)`; `verifyAuditChain` walks `seq` order. Setup uses lock 7002.
- **Roles:** `owner` (exactly one, created by setup) > `admin` > `user`. Checked in `assertCanManage` (`services/admin.ts`) on every admin mutation; the UI mirrors but does not enforce.
- **Password recovery without email:** admin issues `RST-XXXXX-XXXXX` (50 bits, sha256-hashed in DB, 24 h, one live code per user); user redeems on `/reset-password`. Recovery codes only bypass 2FA, not the password.
## Servers, channels and chat (built in M2)

- **Access model:** `loadMember` -> `MemberCtx` (server, my roles, @everyone, all roles) -> `serverPerms` / `channelPermsFor` (shared `computePermissions` with the channel's overwrites; no ViewChannel = 0 = invisible). Used by REST handlers (`requireMember`, `channelAccess`) and by socket subscriptions.
- **Ownership and roles:** each server has exactly one owner (full rights), an implicit @everyone role (position 0, default `DEFAULT_EVERYONE` permissions) and user roles ordered by `position`. Permissions are decimal strings of a bigint bitfield (19 flags). Rules in DECISIONS ADR-034.
- **Channels:** `category | text | voice`; a text channel may sit under a category and inherits the category's overwrites (merged per bit, ADR-039); per-channel overwrites for roles or members; voice channels exist as data but cannot be joined until M5 (the UI shows them greyed).
- **Messages:** sealed body (`content_enc`), author, timestamps; list is keyset-paginated on the ULID id; unread via `read_states`.
- **Realtime flow:** browser opens one WebSocket (session cookie) -> joins `user:<id>` and `srv:<id>` rooms -> the open server view subscribes every readable text channel (`ch:<id>`) -> `POST /channels/:id/messages` stores the sealed message then emits `message.new` to `ch:<id>`. Any change to roles/overwrites/membership calls `revalidateServer` / `removeUserFromServer` / `dropServer`, which drop sockets from rooms they may no longer read. A revoked session disconnects its sockets (`SessionService.onRevoke`).
- **Platform vs server admin:** platform admins manage accounts and can suspend servers, but are not members and see no message content (reported-message review is built, ADR-028/ADR-047).
- **Client state:** react-query for server detail/members/lists, a reducer per open channel for messages, one `SocketProvider` for presence and invalidations.

- **Web:** SPA with react-router; `AuthProvider` holds `me` and `public-config` queries; fresh installs (`needsSetup`) redirect everything to `/setup`; admin routes gated by role in UI and API.

## Server setup and operations (scripts)

`setup-server.sh` (host preparation + start) -> `install.sh` (secrets, `.env`, `deploy/livekit/livekit.yaml`) -> `docker compose up -d --build`. Secrets live in `deploy/secrets/` (directory 700, files 644 so the non-root API container can read the bind-mounted files). `kenareham.sh` is the operator tool; `doctor` verifies secrets, compose validity, container health, the HTTPS health answer, disk, firewall, and that ports 5432/6379/3000 are not exposed. Details and options: `docs/INSTALL.md`, decisions ADR-040.

## Rich chat (built in M3, ADR-041 to ADR-047)

- **Message DTO** (`toDtos`) is assembled in one place: sealed body decrypted, `replyTo` preview, attachments, reactions (with the viewer's own), mentions, thread info. Thread messages (`thread_id` set) are excluded from the channel timeline, unread and mention counts.
- **Mentions:** parsed server-side from `@username`/`@everyone`; rows in `message_mentions` only for users who can read the channel; the mentioned user gets a `mention` socket event; `/api/me/servers` returns unread and mention summaries for the rail.
- **Uploads:** multipart -> size limit -> magic-byte sniff -> scan if required (platform OR server OR user flag; fail closed) -> sharp re-encode + thumbnail for images -> per-file key wrapped by the Keyring -> encrypted blob on the `uploads` volume. Attached to a message through `attachmentIds`; unattached uploads are removed after 1 h. Downloads go through the API with a permission check.
- **Search:** `search_tokens` (channel, HMAC of normalized word, message); whole-word AND; edits re-index; `reindexAll` after key rotation.
- **Reports:** `reports` holds a sealed snapshot (AAD `report:<id>`); platform admins see metadata, opening one is audited; resolving can delete the message and/or suspend the author.
- **Retention + jobs:** `servers.retention_days` and platform `retention_max_days`; `jobs.ts` runs hourly inside the API (single instance; KV-counter lock) and also clears orphan blobs and old reports.
- **Data model additions:** `message_reactions`, `message_mentions`, `threads`, `attachments`, `search_tokens`, `reports`; columns `messages.reply_to_id/thread_id/mention_everyone`, `servers.retention_days/scan_required`, `users.force_scan` (migration `0002_rich_chat.sql`).

## Direct messages (built in M4, ADR-048 to ADR-052)

- **Storage:** a conversation is a `channels` row with `server_id NULL`, type `dm` or `group_dm`, `encryption_mode` ('server' or 'e2ee', see the end-to-end section), `owner_id` (groups), `pair_key` (1:1, unique), and a sealed name for groups (AAD `dmname:<id>`). `dm_participants(channel_id, user_id, hidden_at)` is the membership; `user_blocks(blocker_id, blocked_id)` the blocks.
- **Access:** `channelAccess` returns `{channel, m: null, perms: DM_PERMISSIONS, participantIds}` for conversations (404 for non-participants), so messages, reactions, uploads, reports and socket subscriptions need no separate DM path. `ChannelAccess.m` is null there; code that needs the server must handle that (the type system enforces it).
- **Who may start one:** `assertCanDm` (generic `dm_unavailable` for every failure): target active, no block either way, and a friendship (`friendships` row with status accepted) unless the platform setting `dm_requires_friends` is off, in which case a shared server is enough. `services/friends.ts` owns requests, the block/shared-server helpers and the `friend.changed` events; a block calls `dropFriendship`.
- **Sending:** `assertDmWritable` (1:1: either person blocked the other, or the other is disabled -> `dm_unavailable`), then the normal send path; `afterDmMessage` un-hides the conversation for everyone and emits `dm.activity` to each participant's user room. Mentions resolve only among participants.
- **Membership changes** call `Realtime.revalidateChannel`, which re-checks every socket in that channel room and drops the ones that may no longer read it.
- **Unread:** counted from `read_states` as messages by other people newer than your last-read id (cap 99). The rail badge sums the open conversations.
- **Retention/reports/search:** platform retention maximum applies to DM messages (`jobs.ts`); reports have a nullable server; per-conversation search reuses the blind-index search core.

## Voice and video (built in M5, ADR-054 to ADR-058)

- **Join:** `POST /voice/join` -> `voiceAccess` (same `channelAccess` as everything else: hidden or foreign channels are 404; server voice channel needs Connect; DM needs participation and no block) -> room cap check -> one-session rule -> token signed with the LiveKit API key and secret (`livekit-server-sdk`, no network) carrying room, `canSubscribe`, `canPublish` and `canPublishSources` derived from Speak, Video and any moderator mute -> presence written to KV.
- **Presence:** `voice:u:<userId>` (JSON: room, channel, server, state flags, rights; TTL 45 s, refreshed by the client heartbeat) and `voice:r:<room>` (set of user ids, pruned on read). Server-mute flag `voice:smute:<room>:<user>` (12 h). Everything is rebuilt by the next heartbeat if Redis is flushed.
- **Events:** `voice.changed` (server room) and `call.changed` (conversation participants) say only which channel changed. `call.incoming` rings the other participants of a conversation when its room was empty.
- **LiveKit admin calls** (`livekit.ts`: `setPublishSources`, `disconnect`) go to `LIVEKIT_API_URL` (production: `http://caddy:8081`, an internal-only Caddy listener; development: LiveKit directly). Tests inject `FakeVoiceAdmin`.
- **Revocation:** `realtime.ts` calls `voice.revalidateServer` / `revalidateDm` from `revalidateServer`, `removeUserFromServer`, `dropServer` and `revalidateChannel`; `servers.ts` closes the rooms of deleted channels and servers; blocking re-checks the 1:1 room.
- **Config:** `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` (or `_FILE`), `LIVEKIT_URL` (what browsers connect to; default derived from `PUBLIC_ORIGIN`), `LIVEKIT_API_URL`. Without a key and secret voice is off (`/voice/config` says so, joins answer 503).
- **Smoothness (after 1.4.0, ADR-088):** `preloadVoice()` starts loading `livekit-client` when a call is likely (voice channel opened, Join pointed at or touched, ringing) and the join token is fetched in parallel; LiveKit's `Reconnecting`/`Reconnected` drive a "Reconnecting…" status (the call is not torn down), `ConnectionQualityChanged` a per-tile weak/lost mark; phones capture 540p. Audio already uses LiveKit's defaults (Opus with RED and DTX for mono), adaptive stream, dynacast and simulcast. Reconnects and weak own connections go to the `client` log.
- **Screen sharing (ADR-089):** `ShareModal` (in `VoiceUI.tsx`) picks a preset or resolution/frame rate/what to keep under pressure/sound; `callTuning.shareOptions` turns that into LiveKit capture options (resolution as an ideal size with the frame rate, content hint, stereo sound without voice processing, system audio offered) and publish options (`screenShareEncoding` max bitrate = pixels x fps x 0.08 within 0.8-12 Mbit/s, `degradationPreference`, 128 kbit/s stereo audio without DTX/RED). LiveKit adds a half-size simulcast layer for screen shares by default. Settings are kept in localStorage (`kn-screen-share`, checked on read). Tiles with video have a full-screen button; adaptive stream then subscribes the full layer.
- **Client:** `apps/web/src/voice/`: `VoiceProvider` (lazy `livekit-client`, one room for the whole app, heartbeat, controls, devices, 25 s connect timeout), `VoiceUI` (dock, stage and tiles, controls, device dialog, join button, people list, incoming call), `VoiceChannelView`.

## Client polish (built in M6, ADR-061 to ADR-064)

- **Installable app:** `manifest.webmanifest` + icons (`scripts/make-icons.mjs` draws them with sharp) + `public/sw.js`. The service worker caches only `/assets/*` (content-hashed, public) and the last page shell; it ignores `/api`, `/socket.io`, `/rtc`, its own file, other origins and every non-GET request (tested in `pwa/sw.test.ts`, mutation-checked). Page loads go to the network first, so a release is picked up at once; Caddy sends `immutable` for hashed files and `no-cache` for pages.
- **Push:** the browser subscribes with the server's VAPID public key (`GET /push/config`; the key pair is created on first use, the private half sealed with the master key in `settings`). `services/push.ts` `notify()` is called after a DM message (`afterDmMessage`), a channel mention (`messages.ts`), a call ring (`voice.ts`) and a friend request (`friends.ts`); it is fire-and-forget. For each recipient it checks the per-kind switch (`users.notify_prefs`), whether any of their sockets is visible (`Realtime.isUserActive`, fed by the client's `visibility` event), and a KV throttle (`push:t:<user>:<kind>`), then sends one encrypted message per device through `PushSender` (`web-push`; a fake in tests). Subscriptions (`push_subscriptions`) hold the sealed endpoint + keys, a keyed hash of the endpoint (unique), the language and the login session id; a dead login (revoked or expired) deletes its subscriptions, `404/410` from the push service deletes the row, ten failures in a row too. `isAllowedPushEndpoint` only accepts the vendors' HTTPS hosts (SSRF guard). The API container is on the `edge` network for outbound access.
- **Client:** `apps/web/src/pwa/` (service worker registration in production builds only, install prompt hook, push subscribe/sync helpers, icon badge + title count), `pages/account/Notifications.tsx`, `AppShell` (badge, "navigate" message from the service worker after a tap, subscription sync on start and language change), `socket.tsx` (visibility event).
- **Code splitting:** `components/lazyRoute.tsx` for the admin area and the account page, `React.lazy` for the server settings dialog, `livekit-client` (M5) and the Persian texts load on demand.
- **Accessibility:** `components/useDialog.ts` (focus in, Tab trap, Escape, focus back) used by `Modal` and the server settings dialog; `<main id="main">` in `AppShell`, `ServerView` and `DmView` with a skip link; the title of a channel, conversation or the friends list is the page `<h1>`; the rail has its own dark palette in the light theme; `prefers-reduced-motion` disables animation.

## Backups, account deletion and operations (built in M7, ADR-065 to ADR-070)

- **Backup format** (`apps/api/src/backup.ts`): `KNB1` header (magic, key id, 16-byte salt) then chunks `[length+last-flag (4 bytes)][AES-256-GCM ciphertext+tag]` of up to 1 MiB; key = HKDF(master key, salt, `kenareham:backup:file`) (`Keyring.fileKey`); nonce = chunk counter; AAD = header + length field. `openStream` refuses anything that is not exactly what `sealStream` produced. `apps/api/src/cli.ts` (`dist/cli.js seal|open`, stdin to stdout) runs inside the API container.
- **Backup flow** (`kenareham.sh`): `pg_dump | gzip | cli seal` and `tar of /data/uploads | cli seal` into `backups/kenareham-<time>.partial`, `meta.json` last, rename, read-back verification, prune to `BACKUP_KEEP`, optional rsync to `BACKUP_COPY_TO`, status to `deploy/status/backup.json` (mounted read-only at `/status`; `services/backup-status.ts` reads it for the admin Overview). **Restore**: verify, version check, confirmation, safety backup, stop API, drop and recreate the database, load, restore uploads through a one-off API container, `FLUSHALL` Redis, start API, wait for health. **Deep verify** restores the dump into a scratch database `kenareham_verify`. Scheduling is a systemd timer (`kenareham-backup.timer`, `Persistent=true`).
- **Account deletion** (`services/account.ts`): re-authenticates, refuses owner and server owners, leaves servers and groups through the normal paths (so other clients update), optionally purges the person's messages (`purgeMessages`), deletes personal rows, turns the `users` row into an empty shell (`status: deleted`, username `deleted-<id>`, `username_lower: deleted:<id>`, password hash `!deleted`), revokes sessions (which ends push devices) and writes the audit entry.
- **Proxy trust:** `config.trustProxy` is a hop count; `app.ts` passes a function trusting only the first N hops, so the per-address rate limits cannot be steered by a spoofed header.
- **CI** (`.github/workflows/ci.yml`): lint, test, build, `pnpm audit --prod --audit-level high`; ShellCheck, LF endings and `docker compose config`; image builds and Trivy scans.

## The owner panel (built in 1.1.0, ADR-071 to ADR-074)

- **Insights** (`services/insights.ts`): `storage` (aggregate SQL: `pg_database_size`, sums over `attachments`, counts over `messages` per server, `statfs` of the uploads folder), `activity` (online people from `Realtime.onlineUserCount`, live voice rooms from the `voice:rooms` index through `voice.liveRoomStats`, per-day message and registration counts), `security` (two-step coverage, administrators without it, `stat:signin_fail:<day>` counters written by `recordLoginFailure`). Cached 30 seconds in the key-value store, except live figures.
- **Site** (`services/site.ts`): settings `brand_name`, `brand_welcome`, `brand_logo` (base64 WebP made by sharp), `announcement` (JSON with id and expiry). `/public-config` exposes the brand; `/brand/logo` serves the logo publicly; announcements reach clients through `GET /announcement` plus the `announcement.changed` event (`Realtime.toEveryone`).
- **Hand-over:** `admin.transferOwnership` (re-authentication, two roles swapped in one transaction) and `servers.transferServer` (owner or platform administrator, target must be an active member, `ownerId` update, sockets re-validated).
- **Moderator reports:** `reports.listReports/getReport/resolveReport` take an optional `{serverId}` scope; `reports.requireModerator` checks ManageMessages; moderators get only dismiss and delete, and cannot resolve reports they authored or filed.
- **Bulk actions:** `admin.bulkUserAction` and `bulkRevokeReferrals` call the single-item functions, so every authorization rule and audit entry is the same as for one item.

## Logs and diagnostics (built in 1.2.0, ADR-075 to ADR-078)

- **One logger, one file per kind of event** (`apps/api/src/logging.ts`): `app`, `http`, `admin`, `auth`, `security`, `error`, `realtime`, `voice`, `push`, `files`, `jobs`, `client`. `kenareham.sh` adds `backup` and `ops` in the same format. Lines are `time LEVEL kind.event key=value ...`. The files are in `deploy/logs` on the host (bind mount to `/var/log/kenareham`), rotated by size (`LOG_MAX_MB`, `LOG_KEEP`). Writes are buffered (250 ms, immediate for errors, flushed on exit) and can never break the app: if the folder is unwritable the API warns once and uses the container log only. The container log keeps `app`, `jobs`, `error` and every warning and error.
- **Request references:** Fastify generates an 8-hex id per request (never taken from the client), returns it as `X-Request-Id`, and an `AsyncLocalStorage` (`requestContext`) adds `req=` and, after `requireAuth`, `user=` to every line written during the request, so one grep follows a request across files. Unexpected failures answer 500 with `requestId`; the stack goes only to `error.log`.
- **Central places:** the `onResponse` hook writes the `http` line (route pattern, never the URL; quiet routes at `debug`; `admin.action` for mutating `/api/admin` calls); the error handler writes `error.unhandled`, and refusals to `auth.refused` (auth routes) and `security.*` (429, bad origin, 403). Services add domain events (`auth.login_failed`, `voice.join`, `voice.livekit_failed`, `push.delivery`, `files.stored`, `realtime.connected`, ...). Connection trouble of Postgres (pool errors, which used to be unhandled) and Redis is logged to `app`.
- **Browser side:** `diagnostics.ts` keeps the last 40 events (API failures with their reference, console errors), installs `error` / `unhandledrejection` handlers, reports real problems to `POST /api/client-log` (at most 10 per page load, the same problem once a minute), and builds the text of Account, Help. `ErrorBoundary` replaces a blank page after a crash. Voice failures (mic refused, join, connect timeout, unexpected disconnect) are reported with the microphone and camera permission states.
- **Bug report:** `kenareham.sh report` collects version, host, service state, `doctor`, 24-hour error counts, the tails of every log and container log, and passes it all through a redaction filter (IP addresses shortened, e-mail, token-like strings, the setup token).

## Reporting and statistics (built in 1.3.0, ADR-081 to ADR-083)

- **Reports** (`services/reports.ts`, table `reports`): `target_type` message | user | server, `category` from a fixed list (`packages/shared/src/reports.ts`, shared with the app), `author_id` = the person the report is about (message author, reported person, server owner). Every report seals a snapshot (purpose `messages`, AAD `report:<id>`): the message, or only the person's names, or the server's name and size. One open report per reporter and target (unique index for messages; partial unique indexes for people and servers), so a person can be reported again once the first was handled. Visibility: message reports from a server go to that server's moderators (ManageMessages) and to platform administrators; person and server reports to platform administrators only (the moderator scope is forced to `target_type = 'message'` in list, open and resolve). People can only report someone they share a server or a conversation with, or a friend; anything else is the same 404 as an unknown id. Actions are per kind (`ACTIONS`), and resolving closes every open report about the same thing. The reporter sees their own reports (`/me/reports`: kind, category, status, dates, never notes or moderator names) and can withdraw an open one (`withdrawn`).
- **The app:** a "⋯" menu on every message (`chat/MessageMenu.tsx`) carries every action, so phones (no hover; long press opens it too; a bottom sheet under 640 px) and keyboards (arrow keys, Escape returns focus) reach Report; the hover toolbar stays as a shortcut. `chat/ReportDialog.tsx` is one dialog for the three kinds (category list, details, who will see it); it is reached from the message menu (the message or its author), a member's profile, a 1:1 conversation's details and the server menu. Account, My reports. Administrators get the open count on their account button and in the menu (`/admin/reports/count`, refreshed by `report.new` / `report.resolved`), filters in the queue (kind, category, person; kept in the address), the person's history in each report and on the user page.
- **Statistics** (`services/stats.ts`, table `stat_days`): counts the data remembers (messages, distinct authors, new accounts, servers, reports) are grouped per UTC day when asked, for 7/30/90/365 days plus the period before; figures it does not remember are snapshotted into `stat_days` (accounts, servers, files and bytes, database size every hour by the maintenance job; online and voice peaks sampled every 10 minutes and kept with `greatest()`). Cached 60 s in the key-value store. `/admin/stats.csv` writes the same rows. The page (`pages/admin/Statistics.tsx`) shows stat tiles with the change against the previous period, six single-series column charts (`components/ColumnChart.tsx`: one validated gold per theme, hairline grid, hover and arrow-key readout) and a table of every day; a year is drawn week by week (`statsSlots.ts`).

## End-to-end encrypted conversations (built in 1.4.0, ADR-084 to ADR-087)

- **Crypto** (`packages/shared/src/e2ee.ts`, Web Crypto only, used by the app and the tests): identity = ECDH P-256; backup = PBKDF2-SHA256 + AES-256-GCM (AAD `backup|v1|<userId>`); conversation key = random AES-256 per epoch, wrapped with ECDH -> HKDF-SHA256 (salt `kenareham-e2ee|<channel>|<epoch>`, info `wrap-v1`) -> AES-GCM (AAD `wrap|<channel>|<epoch>|<recipient>|<wrapper>`); message = AES-GCM over JSON `{t}` (AAD `msg|v1|<channel>|<epoch>|<sender>`); sealed values are `ivB64.ciphertextB64`. Safety number = SHA-512 of both ids and keys -> 12 x 5 digits; fingerprint = first 8 bytes of SHA-256.
- **Storage:** `e2ee_identities(user_id, public_key, key_version, backup jsonb)`, `e2ee_channel_keys(channel_id, epoch, recipient_id, recipient_key_version, wrapped, wrapper_id, wrapper_public_key)`; `channels.e2ee_epoch` and `e2ee_rotate`; `messages.e2ee_epoch` (not null = `content_enc` holds the browser's ciphertext as is, not sealed with the master key; no search tokens). Migration `0007_end_to_end_encryption.sql` (additive).
- **Server** (`services/e2ee.ts`): validates formats, gives public keys only for people the asker knows, checks a rotation (exactly the current people, each at their current key version, epoch = current + 1, conditional update), marks rotation on membership changes (`dms.ts`) and resets, forgets keys on account deletion. `messages.ts` `checkE2ee` enforces ciphertext-only, no files, current epoch, no pending rotation; `search.ts` and `uploads.ts` refuse; `reports.ts` stores the reporter-supplied text.
- **Browser** (`apps/web/src/e2ee/`): `keystore.ts` (IndexedDB, non-extractable private key, memory fallback; seen and verified keys in localStorage; cleared on sign-out), `E2eeProvider.tsx` (status off/locked/ready, setup, unlock, reset, lock, one `ConversationCrypto` per conversation), `conversation.ts` (load and unwrap keys on demand, make the first or a new key, retry on 409, encrypt, decrypt with a per-ciphertext cache), `E2eeUI.tsx` (Account card, unlock dialog, conversation hook with the key-change list, decrypted message list, safety numbers). The message list, composer, edits, retries and reports go through the conversation's crypto; encrypted messages the browser cannot open show as such.

## Movie nights, calls, chat speed, polls and pins (built in 1.5.0, ADR-088 to ADR-092)

- **Calls (browser):** `voice/callTuning.ts` holds the pure decisions (share presets and bitrate, the administrators' ceiling `clampShare`, push-to-talk and volume settings, the weak-connection mark, phone capture size). `VoiceProvider` keeps per-viewer volumes (voices vs. `ScreenShareAudio` elements), push to talk (key listener ignoring text fields, release on blur, hold button), the no-answer notice, and reports the share bitrate in the heartbeat. `VoiceUI` has the share dialog, the ⚙ dialog (devices, volumes, push to talk), theater view (CSS on `.voice-stage.theater`), tile volume and full screen, and the incoming-call ring with missed calls (ring stops on answer, decline, 30 s, or the room emptying via `call.changed`).
- **Ceiling and estimate (server):** settings `share_max_resolution` (stored as a number: 720, 1080, 1440 or 0 for none, because a numeric-looking text comes back from JSON as a number) and `share_max_fps`; `voice.shareLimit()` feeds `/voice/config` and `/voice/join`. `liveRoomStats` adds screens, cameras and `shareOutMbps` = sharer kbps x (people in room - 1).
- **Chat speed (browser):** `useMessages.ts` keeps an in-memory map of up to 30 feeds x 100 messages; opening a feed shows it at once (`merge`) and the server page then replaces it (`refresh`: keeps only unsent local messages). Cleared on sign-out. Socket.IO tries WebSocket first and falls back to long-polling (`tryAllTransports`); the server already allowed both.
- **Sounds (browser):** `sounds.ts` (Web Audio tones; preferences in localStorage; `shouldChime` decides) and `chat/SoundEvents.tsx` (listens to `dm.activity`, `mention`, `message.new`).
- **Pins:** `messages.pinned_at/pinned_by` (+ partial index), `services/message-extras.ts` (`setPinned`, `listPins`); servers need ManageMessages, conversations any participant; 50 per channel; changes broadcast as `message.update`.
- **Polls:** `polls(message_id, options_enc sealed with AAD poll:<id>, multi, closes_at, closed_at)` and `poll_votes(message_id, user_id, option)`; the question is the message text. `services/polls.ts` validates and builds DTOs (counts, voters, the viewer's own answers only); `message-extras.ts` votes (replace in a transaction) and closes. Not in end-to-end encrypted conversations; polls cannot be edited. The reducer keeps my own `myVotes` when a broadcast (counts only) arrives.
- **Nicknames:** `server_members.nickname` (existed since M2) is now settable by the member (`servers.setNickname`), shown wherever member names are.
- Migration `0008_pins_polls_nicknames.sql` (additive).
- **Builds (1.5.1, ADR-093):** both Dockerfiles set pnpm's network settings through `npm_config_*` (10-minute fetch timeout, 5 retries, 4 downloads at a time, store in `/pnpm-store` as a BuildKit cache mount `kenareham-pnpm`, packages copied rather than linked); `NPM_REGISTRY` (compose build argument from `.env`) sets `npm_config_registry`; pnpm itself is installed with `npm install -g pnpm@9.15.4` in its own cached layer (1.5.2, ADR-094); `update` probes the registry for 20 s first.
