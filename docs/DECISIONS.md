# Decision log

Append new entries at the bottom. Never rewrite history: if a decision is reversed, add a new entry with `Supersedes: ADR-00X`.

Format: **Context -> Decision -> Alternatives rejected -> Consequences.**

---

### ADR-001: Privacy model = strong server-side security, no E2EE in v1
- Date: 2026-10-11 · Source: owner
- Decision: TLS + encryption at rest + hardened containers. Optional E2EE for DMs is only a possible later roadmap item.
- Rejected: full E2EE (breaks search/history/moderation, hard key recovery); hybrid E2EE-for-DMs (deferred).
- Consequences: the server operator technically holds the master key; mitigated by admins having no UI to read content.

### ADR-002: Must work with no public domain (LAN/VPN/home server)
- Date: 2026-10-11 · Source: owner ("TLS fallback")
- Decision: `KENAREHAM_MODE=lan` uses Caddy's internal CA; installer explains exporting/trusting the root cert. HTTPS stays mandatory.
- Rejected: allowing plain HTTP (browsers block camera/mic without a secure context, and it defeats the privacy goal).

### ADR-003: Stack = TypeScript monorepo: React + NestJS(Fastify) + PostgreSQL + Redis
- Date: 2026-10-11 · Source: owner chose the recommended option.
- Rejected: Go backend, Python/FastAPI.

### ADR-004: Voice/video via self-hosted LiveKit
- Date: 2026-10-11 · Source: owner.
- Rejected: P2P mesh (quality collapses past about 4 users, exposes IPs), third-party video SaaS (conflicts with privacy).
- Consequences: needs UDP ports and TURN; LiveKit runs with `network_mode: host`. Media is hop-by-hop encrypted (DTLS-SRTP); the SFU can see media unless optional E2EE is added later.

### ADR-005: Registration only with an admin-created referral code
- Date: 2026-10-11 · Source: owner.
- Decision: Login/Register pages; registration needs a referral code from the admin dashboard. First admin via one-time setup token. Referral codes are separate from server invites.

### ADR-006: Searchable encryption via blind index
- Date: 2026-10-11
- Context: owner wants search and message encryption at rest.
- Decision: store only sealed bodies plus HMAC tokens of normalized words, scoped per channel. Persian normalization (yeh/kaf/ZWNJ/diacritics/digits).
- Rejected: plaintext FTS index (defeats encryption at rest); no search.
- Consequences: exact-word search only, no prefix/fuzzy. Master-key rotation also needs re-indexing (index key derives from the current key). The tokens leak word-equality patterns within a channel; acceptable for this threat model.

### ADR-007: Opaque Redis sessions instead of JWT
- Date: 2026-10-11
- Reason: instant revocation (admin force logout, log out everywhere) and fewer pitfalls.

### ADR-008: No email/SMTP in v1
- Date: 2026-10-11 · Status: assumed default, awaiting owner confirmation.
- Reason: avoids a third party handling user data. Recovery through admin-issued reset codes and recovery codes.

### ADR-009: Admins cannot read message content
- Date: 2026-10-11 · Status: assumed default, awaiting owner confirmation (open question 5).

### ADR-010: Encrypted backups enabled by default
- Date: 2026-10-11
- Context: the owner did not select backups; included anyway because losing data is also a data-safety failure. Easy to remove.

### ADR-011: One version for the whole monorepo, SemVer by update weight
- Date: 2026-10-11. See VERSIONING.md. Pre-1.0 Heavy changes bump MINOR.

### ADR-012: Use `corepack pnpm@9.15.4`, no global pnpm
- Date: 2026-10-11
- Reason: dev PC has Node 24 and corepack but no pnpm or Docker. `packageManager` in root `package.json` pins pnpm.

### ADR-013: Keep shell scripts and YAML on LF
- Date: 2026-10-11
- Reason: Git on Windows rewrites to CRLF, which breaks `install.sh` on Linux. Enforced in `.gitattributes`.

---

### ADR-014: Drizzle ORM + PGlite instead of Prisma
- Date: 2026-10-11 · Supersedes the "Prisma" part of ADR-003 / PLAN section 2 · Source: Claude (owner not asked; implementation detail)
- Context: the dev PC has no Docker/Postgres. We want tests with real Postgres semantics (transactions, unique violations, advisory locks, `UPDATE ... RETURNING`).
- Decision: Drizzle ORM (SQL-first, plain SQL migrations via drizzle-kit). Production uses node-postgres; dev/tests use PGlite (Postgres compiled to WASM) through the same Drizzle schema.
- Rejected: Prisma (driver-adapter story for PGlite is experimental, heavier engine binaries in the image); mocking the DB (would not test the race-safety of referral codes or the audit lock).
- Consequences: no Prisma Studio; migrations are SQL files committed in `apps/api/drizzle/`. Real-Postgres path is still unverified until run on Docker.

### ADR-015: Plain Fastify + zod instead of NestJS
- Date: 2026-10-11 · Source: Claude (fits the owner's "NestJS/Fastify" choice label; owner not asked)
- Context: Nest's decorator metadata needs SWC/ts-jest style tooling under ESM + Vitest, adding friction without benefit at this size.
- Decision: Fastify 5, route modules as functions taking `AppContext`, services as plain functions, zod validation at every boundary.
- Rejected: NestJS (DI/modules overhead, test setup cost). Can still be revisited; services are framework-free.

### ADR-016: Hand-written CSS instead of Tailwind
- Date: 2026-10-11 · Source: Claude
- Decision: one `styles.css` with CSS variables and logical properties (`margin-inline`, `text-align: start`) so RTL works without extra classes. Fewer build dependencies, strict CSP friendly.

### ADR-017: KV abstraction with memory + Redis implementations
- Date: 2026-10-11
- Decision: sessions, counters and challenges go through a small `KV` interface (`kv.ts`). `MemoryKV` has an injectable clock so tests can move time; `RedisKV` is used when `REDIS_URL` is set (required in production).
- Consequences: in-memory mode is single-process and loses everything on restart: development only (config refuses it in production).

### ADR-018: Tamper-evident audit log via hash chain
- Date: 2026-10-11
- Decision: each audit row stores `prev_hash` and `hash`; writes take an advisory lock so the chain cannot fork; `/admin/audit/verify` recomputes it. No IPs, secrets or message content are stored. Failed logins are not audited (noise under attack).
- Limit: detects edits and deletions of past rows, but an attacker with full DB write access could rewrite the whole chain; mitigation (external anchoring of the head hash) is a later option.

### ADR-019: Three independent login counters
- Date: 2026-10-11
- Decision: failures are counted per (user, IP), per user, and per IP. Locking only per user would let anyone lock out a victim; only per IP would allow distributed guessing. Thresholds in `security/rate-limit.ts`.

### ADR-020: Owner / admin / user role hierarchy
- Date: 2026-10-11 · Source: Claude (extends owner's "admins" requirement)
- Decision: the account created at setup is `owner`. Admins manage only normal users; only the owner promotes/demotes admins; nobody manages the owner or themselves destructively. Enforced in `assertCanManage`.

### ADR-021: Referral codes stored in plaintext
- Date: 2026-10-11
- Reason: admins must be able to copy a code or invite link later ("practical dashboard"). Codes are 60-bit random, limited-use, expiring and revocable, and guesses are rate-limited. Reset codes and recovery codes, which grant account access, ARE stored only as sha256 hashes.

### ADR-022: Own TOTP implementation
- Date: 2026-10-11
- Reason: ~60 lines, verified against RFC 6238 test vectors, avoids a dependency in the auth path. Adds replay protection (a time-step code works once) and seals the secret with `Keyring`.

### ADR-023: Production images: Caddy carries the web build
- Date: 2026-10-11
- Decision: `deploy/caddy/Dockerfile` builds the SPA and copies it into the Caddy image, so there is no separate `web` service. API image is multi-stage and uses `pnpm deploy --prod`. Both are **unverified** until built on a Docker host.

---

## Owner answers to the open questions (2026-10-11)

Answers given by the owner after M1. Where the owner's wording was open to interpretation, the interpretation is stated and can be corrected.

### ADR-024: Deployment = public VPS with a domain
- Default install mode is `public` (Let's Encrypt). LAN mode stays supported and tested but is no longer the default.

### ADR-025: Sizing target = 4 vCPU / 8 GB RAM
- Plan for 100-500 users and video calls of about 10-25 people. ClamAV (about 1 GB) fits. Limits (upload size, call size) stay configurable in the admin dashboard.

### ADR-026: Default UI language = English
- Visitors get English unless they explicitly pick another language (saved in the browser; then synced to the profile). The previous "follow browser language" behaviour was removed (`apps/web/src/i18n.ts`). Persian stays fully supported; Persian-first branding is not wanted.

### ADR-027: Server creation = admins, plus members the admins approve
- Interpretation: a per-user flag `can_create_servers` (default off) that admins/owner can switch on in the admin dashboard; admins and the owner can always create servers. Needs a users-table migration and a toggle in the user modal (M2).

### ADR-028: Moderation = member reports, admins review only the reported message
- Owner's wording: a reported message is automatically sent to admins for checking.
- Interpretation: a member reports a message (with an optional reason); the system automatically places that one message (decrypted for the reviewer, plus reporter/author/server/channel/time) in an admin "Reports" queue. Admins see only reported messages, never browse content. Actions: dismiss, delete the message, suspend the author; every view/action is written to the audit log. Server owners/moderators moderate inside their own servers as usual. Reports for E2EE DMs (ADR-030) must carry the reporter's attached copy.
- Supersedes the assumption in ADR-009 that admins have no access at all: they have access only to reported messages.

### ADR-029: Retention = per server, with a platform-wide override
- Each server owner sets how long its messages/files are kept (including "forever"). The platform owner can force a platform-wide maximum from the admin dashboard that overrides any server setting. Enforced by an hourly job inside the API (built in M3, see ADR-046). Account-deletion rules are designed on top of this (to do).

### ADR-030: E2EE = DMs and group DMs only, chosen when the conversation is created
- Owner's wording: "E2EE for all messages but members can choose before starting a DM".
- Decision (confirmed scope: DMs and group DMs only): at creation the member picks "Private (E2EE)" or "Standard"; the mode is fixed for that conversation. Server channels are never E2EE. E2EE conversations have no server-side search and no server-side moderation (see ADR-028). Standard DMs keep the server-side encryption of ADR-006.
- Timing: implemented after v1, but the DM schema in M4 must already carry an `encryption_mode` column so nothing needs migrating later.

### ADR-031: Antivirus = optional ClamAV service with owner-controlled policy
- Interpretation: ClamAV ships as an optional compose service. The owner decides where scanning is required: a platform default (off/on), per-server override, and per-user "must scan" forcing. Uploads that must be scanned are rejected if the scanner is unreachable. Implemented with uploads in M3.

---

## Milestone 2 decisions (2026-10-11)

### ADR-032: Black and gold visual identity
- Source: owner ("gold and black and fancy"). Dark = near-black surfaces + warm ivory text + gold gradient accents; light = ivory + deep gold with a dark rail. Cinzel for headings/brand (Latin only; Persian falls back to Vazirmatn), Inter + Vazirmatn for body, all self-hosted via `@fontsource` so the strict CSP and the no-third-party rule hold. Colours are CSS variables in `styles.css`; change them there.

### ADR-033: Authorization lives in one module; hidden things are 404
- `services/access.ts` loads a member's roles and a channel's overwrites and calls the shared `computePermissions`. Every REST handler and every socket subscription goes through it. Non-members get 404 for servers, channels and messages (so existence is not leaked); 403 only when the caller can see the thing but lacks the right. Channels inherit category overwrites since ADR-039 (this sentence originally said they did not).

### ADR-034: Role hierarchy = numeric positions (higher = more senior)
- @everyone is 0, new roles start at 1 and push the rest up, so the first-created role ends up on top until reordered (`PUT /servers/:id/roles/order`). Rules: you can only create/edit/delete/assign/move roles strictly below your own highest role; you can only grant permissions you hold (Administrator holds all); kick/ban need to outrank the target; the server owner outranks everyone and cannot be kicked, banned or demoted.

### ADR-035: Realtime = Socket.IO, single API instance, no Redis adapter yet
- Rooms: `user:<id>`, `srv:<id>` (membership/presence/structure events), `ch:<id>` (messages, typing). Clients must `channel.subscribe`; the server checks view + read-history before joining the room and re-checks after any role, overwrite, ban, kick, suspension or deletion (`revalidateServer`, `removeUserFromServer`, `dropServer`). Presence = "user has at least one socket" via `fetchSockets()`.
- The plan mentioned the Redis adapter; one VPS needs one API process, so it is deferred. Running several API instances requires adding `@socket.io/redis-adapter` first (rooms and `fetchSockets` then work cluster-wide).
- Verified by mutation: sabotaging the kick logic or the revalidation logic makes the matching realtime test fail.

### ADR-036: Messages are hard-deleted; plaintext never stored
- Body is sealed with `Keyring` (purpose `messages`, AAD `msg:<id>`) so a row cannot be swapped. Edit re-seals. Delete removes the row. A message that cannot be decrypted renders as "[unreadable message]" instead of breaking the page. Search index (blind index) and the report queue (ADR-028) arrive in M3.

### ADR-037: Unread = last-read id per user and channel
- `read_states(user, channel, last_read_id)`; the server detail reports `lastMessageId` and `lastReadId` per visible channel; the UI shows a dot when last > read. Authors' own messages count as read. Mention counts were added in M3 (ADR-042). The client subscribes to all readable text channels of the open server to keep dots live; other servers' unread is not shown on the rail yet.

### ADR-038: Server invites are separate from referral codes
- A server invite (8 chars, optional expiry/max uses, revocable) only joins a server and needs an existing account; a referral code creates an account. Both use the same atomic claim pattern (single guarded UPDATE in the same transaction as the insert). Share link format: `/join/<code>`.

---

## Post-M2 decisions (2026-10-11)

### ADR-039: Channels inherit their category's overwrites, merged per bit
- Source: owner ("yes" to Discord-style inheritance). Supersedes the "no inheritance" note in ADR-033.
- Decision: effective overwrites of a channel = its category's overwrites merged with its own per target (role/member). For the same target the channel's explicit allow/deny bits win; bits the channel leaves unset are inherited. Per-bit merging (instead of whole-row replacement) means the UI's empty "add a role" row cannot silently cancel a category rule. Category rows apply to the category itself only for its own visibility. Evaluation order is unchanged (everyone -> roles -> member), so a member-level channel overwrite can reopen something a category role rule denied.
- Where: `mergeOverwrites` / `loadEffectiveOverwrites` in `services/access.ts`; used by server detail, `channelAccess` (REST + sockets) and the overwrite grant check. Changing a category's overwrites already triggers `revalidateServer`, so live subscriptions follow.
- Property-tested: allow and deny bits never overlap after a merge.

### ADR-040: One-command server setup (`setup-server.sh`) + `kenareham.sh`
- Source: owner ("make a bash file for setting up Docker and making the server ready").
- Decision: three scripts with separate jobs. `install.sh` only configures (secrets, `.env`, LiveKit config) and can run non-interactively. `setup-server.sh` prepares the host (Docker from the official apt repo, log rotation, ufw/firewalld, fail2ban, unattended upgrades) and then calls `install.sh` and `docker compose up`. `kenareham.sh` is the day-two tool (status, logs, update, token, doctor, backup-db, ca).
- Safety choices: SSH port is detected from the live session (`SSH_CONNECTION`) and allowed before the firewall is enabled; existing `daemon.json`, secrets and `.env` are never overwritten; Docker packages are blacklisted from unattended upgrades so a Docker upgrade cannot restart containers unannounced; ufw gets a rule allowing only Docker's private ranges to reach LiveKit signaling (port 7880), which also closes the "7880 reachable directly" concern from the M0 notes on hosts using ufw.
- Secret files are mode 644 inside a 700 directory because the API container runs as a non-root user and reads them through bind mounts; mode-600 root-owned files would not be readable.
- Testability: `--dry-run` prints every command; test hooks `KN_OS_RELEASE`, `KN_PKG`, `KN_SKIP_ROOT`, `KN_DAEMON_JSON` allow simulation. Never set them on a real server.
- Not yet verified on a real server with real Docker.

---

## M3 decisions (2026-10-11)

### ADR-041: Replies and threads are columns on messages
- `messages.reply_to_id` and `messages.thread_id`; a `threads` table holds the name and parent. Thread messages are excluded from the channel list, unread and mention counts and shown in a side panel; the DTO of a reply carries a quote preview (author + snippet, "deleted" when the target is gone). Rejected: separate thread channels (extra permission surface).

### ADR-042: Mentions only notify people who can see the channel
- `message_mentions` rows are created only for users with ViewChannel+ReadHistory on that channel, so a mention can never leak a message to someone without access. `@everyone` needs MentionEveryone; usernames `everyone`/`here` are reserved. Counts are per channel; the rail summary comes from `/api/me/servers` (refetch 60 s + on focus) while the `mention` socket event is live.

### ADR-043: Uploads are encrypted, re-encoded and served only through the API
- Per-file random key wrapped by the Keyring (AAD `att-key:<id>`), blob layout `nonce12|tag16|ciphertext`, name sealed (AAD `att:<id>`). jpeg/png/webp are re-encoded with sharp (strips EXIF, bakes in orientation) with an encrypted webp thumbnail; GIF is kept as is. Type comes from magic bytes, never from the client. Non-images are always a download with nosniff + CSP sandbox. Cost: sharp is a native dependency (alpine image unverified) and previews cost CPU on upload.

### ADR-044: ClamAV policy is "any switch requires a scan", fail closed
- Required if platform setting OR server flag OR user flag. Scanner unreachable -> 503 (never silently skip); infected -> 422 and an audit entry. Compose service is under profile `clamav` (off by default, needs ~1-2 GB RAM); toggled with `./kenareham.sh clamav on|off`. It sits on the edge network too, because signature updates need internet.

### ADR-045: Search uses per-channel blind-index tokens
- Whole-word AND matching with the HMAC blind index (ADR-006), Persian normalization from `packages/shared`; edits re-index; `reindexAll` is the key-rotation path. No prefix/fuzzy search by design (the price of no plaintext index).

### ADR-046: Retention and maintenance run inside the API, not in a worker
- Effective retention = min(server days, platform max). An hourly scheduler (KV-counter lock so only one tick runs) purges messages and blobs, GCs unattached uploads and orphan blobs, and purges old resolved reports. A separate worker service waits until there is more than one API process or heavier jobs (M7).

### ADR-047: Reports hand admins one sealed message, nothing else
- Per ADR-028: snapshot sealed with AAD `report:<id>`, one report per (message, reporter), 5 per hour per reporter. The queue shows metadata only; opening a report decrypts that single message and writes an audit entry. Actions: dismiss, delete message, suspend author, or both. Visible to platform admins only for now (open question: server moderators).

---

## M4 decisions (2026-10-11)

### ADR-048: A conversation is a channel row without a server
- `channels.server_id` is nullable; type `dm` or `group_dm`; `dm_participants` holds membership. Messages, reactions, mentions, attachments, search tokens, read states and reports all reference `channels.id`, so they work unchanged and cascade on delete. `channelAccess` is the single choke point and has a DM branch (participant check, fixed permission set `DM_PERMISSIONS`); the compiler found every place that assumed a server. Server-only routes (channel edit/delete/overwrites) return 404 for a DM id. Rejected: separate DM tables (duplicating messages, files, search, reports) and a polymorphic id without foreign keys (no cascades, manual cleanup).

### ADR-049: Who may message whom
- Both people share at least one server, neither blocked the other, the target is active. All failures return the same generic `dm_unavailable` so none of them (unknown user, disabled, no shared server, blocked) can be probed. Rationale: no strangers and no harassment from outside your communities, and no user directory. Blocking is symmetric in effect (neither can message) but only the blocker can see the block. In an existing group a block does not remove anybody (like Discord). The friend-request step that was first rejected was added right after (ADR-053).

### ADR-050: Group rules
- 3 to 10 people; the creator owns the group (rename, add, remove); anyone can leave; when the owner leaves ownership passes to the longest-standing member; when the last person leaves the conversation and its files are deleted. 1:1 conversations cannot be left, only closed (hidden for you; a new message from anyone brings it back; the other person's conversation stays hidden until the first message). The group name is sealed (AAD `dmname:<id>`) because names can be sensitive.

### ADR-051: End-to-end encryption stays reserved (superseded in 1.4.0 by ADR-084 to ADR-087)
- Per ADR-030 the column `encryption_mode` exists (`server` now). Asking for `e2ee` returns 501 instead of silently downgrading, and the new-message dialog shows the option disabled ("coming later"). Standard conversations are sealed with the server key like channel messages, so reports, search and retention work.

### ADR-052: Reports, retention and files in DMs
- A participant can report a message; the report has no server (`reports.server_id` is nullable) and the admin queue labels it "Direct message". Admins still cannot open a conversation. The platform retention maximum purges DM messages (there is no per-conversation setting). Antivirus: the platform setting and the per-user force apply; server flags do not (there is no server).

### ADR-053: A friend step before direct messages
- Source: owner ("add that step first").
- Decision: a friendship (request + accept) is required to start a conversation or add someone to a group. A request needs a shared server and no block, so strangers still cannot be found or contacted; asking someone who already asked you accepts. One `friendships` row per pair (ids sorted, so a pair exists once; status `pending` or `accepted`). A block deletes the row. All failures (no such user, disabled, blocked, no shared server) return the same `friend_unavailable`. 20 requests an hour per user.
- Platform switch `dmRequiresFriends` (default on, admin Settings): when off, sharing a server is enough, which is the ADR-049 behavior. Chosen so an owner of a small, trusting community can drop the extra step.
- Existing conversations are not touched by unfriending (like Discord): the friendship gates *starting* a conversation. Rejected: gating every message on a live friendship (it would silently cut off group conversations people already share).

---

## M5 decisions (2026-10-11)

### ADR-054: The API signs tokens and tracks presence itself; no LiveKit webhook
- A join returns a LiveKit token signed locally (no network call) with exactly the member's rights: room `vc:<channel>` or `dm:<channel>`, `canSubscribe`, and publish sources microphone (Speak), camera and screen share (+ screen audio) (Video); no data channels. Who is in a room is kept in the KV store: `voice:u:<user>` (JSON, 45 s TTL refreshed by a client heartbeat that also reports mute/deafen/camera/screen) and a set per room, pruned on read. Rejected: LiveKit webhooks (needs LiveKit to reach the API across the network boundary and a second source of truth) and polling LiveKit's RoomService (needs network access from the API for every read). Cost: a crashed client disappears after up to 45 s, and the people list is only as accurate as the heartbeat.
- Events carry only the channel id; each client re-reads a list the server filters per viewer, so a hidden channel's members never leak through an event.

### ADR-055: RoomService calls go through an internal-only Caddy listener
- Mute and disconnect need the API to call LiveKit (Twirp over HTTP). LiveKit runs on the host network; the API container sits on an `internal: true` network with no route to the host. Instead of widening the API's network, Caddy (already on both networks, with `host-gateway`) listens on `:8081` (never published) and forwards only `/twirp/livekit.RoomService/UpdateParticipant` and `RemoveParticipant`; LiveKit still demands the API key signature. If LiveKit is unreachable the action fails with 503 `voice_unavailable` and nothing changes. Unverified in Docker.

### ADR-056: Moderation and revocation reuse the realtime hooks
- Server mute revokes the microphone source (the person cannot unmute; the flag survives a rejoin for 12 h); disconnect removes them. Both need MuteMembers, a strictly higher top role than the target, never the owner, never yourself, and are audited (`voice.mute`, `voice.unmute`, `voice.disconnect`). Whenever access may have changed, the existing realtime hooks (`revalidateServer`, `removeUserFromServer`, `dropServer`, `revalidateChannel`) also re-check every voice participant: no Connect or no access -> removed; lost Speak/Video -> publish sources reduced. Channel and server deletion close their rooms; blocking ends a 1:1 call.

### ADR-057: DM calls ring, rooms are limited, one session per person
- A call in a conversation is a room `dm:<channel>`; the first person to join rings the others once (`call.incoming`, rate limited, no ringtone yet). A person can be in one room at a time (joining another leaves the first). Room size is a platform setting (default 25, 2 to 100), answering the owner's earlier "calls of about 10-25" sizing.

### ADR-058: Client design for calls
- `livekit-client` is loaded lazily (about 560 kB, only when someone joins). One provider owns the room so a call survives navigation; a dock shows controls while you browse elsewhere. Deafen mutes every remote audio element and the microphone; a connection that does not complete in 25 s is abandoned with a hint about UDP ports (a stuck "Connecting" was what blocked ports would look like). Device choices are remembered per browser. Rejected for now: push-to-talk, ringtones, call history, TURN over TLS (needs a certificate for the TURN server), LiveKit media end-to-end encryption.
- Testing note: Chrome does not use loopback ICE candidates, so a local LiveKit test needs `node_ip` set to the machine's LAN address.

## ADR-059: Setup fails early and explains itself (2026-10-11)

**Context:** The first real-server run (Ubuntu VM) hit eight avoidable problems: package lock, a placeholder typed as the address, Redis volume permission, port held by our own stack, a hidden database error, a password option ignored, secrets regenerated next to an old database, and a health check that failed for an IP address.
**Decision:** every one of these is now prevented or detected at the start of `setup-server.sh` (address validation, leftover-data guard with an explicit `--fresh`, lock wait, port/clock/swap checks), the derived LiveKit config is rewritten on every setup run, and `kenareham.sh diagnose` turns known log patterns into instructions. The setup finishes with a `doctor` run.
**Rejected:** silently erasing old data to "make it work" (the master key would be lost and the data is unreadable); auto-fixing a mismatched database password (would hide that the secrets folder was replaced, and the master key likely changed too).
**Trade-off:** log matching is by pattern, so new failure types print nothing until a pattern is added; the raw logs are always shown as before.

## ADR-060: LiveKit pinned to the tested version, fixed TURN relay range (2026-10-11)

**Decision:** the image is `livekit/livekit-server:v1.13.9` (the version the voice code was exercised against, instead of v1.8) and TURN relay ports are fixed to UDP 50200-50300 in `livekit.yaml`, so the firewall rules cover them (LiveKit's default 30000-40000 is too wide to open).

## ADR-061: Push notifications carry no content (2026-10-11)

**Context:** Web push goes through the browser maker's service (Google, Mozilla, Apple). The payload is encrypted for the browser (RFC 8291), but that service still sees that a notification was sent, when, to which device, and roughly how big it was.
**Decision:** the payload is a fixed phrase per kind ("New message", "You were mentioned", "Incoming call", "New friend request") in the device's language, plus a same-site path to open. No names, no channel names, no text. Notifications are skipped while the app is open and visible, throttled (one per kind per person per 15 s, calls 5 s), switchable per kind, and the platform owner can switch push off entirely. @everyone does not notify.
**Rejected:** showing the sender and a text preview (a nicer notification, but it would put message content on the vendor's path and on lock screens); a self-hosted push relay (no mobile browser supports it); polling instead of push (cannot wake a closed app).
**Trade-off:** the vendor learns that a given device received a notification at a given time. That metadata cannot be avoided with web push; the owner can turn push off.

## ADR-062: Push endpoints are allow-listed, subscriptions die with the login (2026-10-11)

**Decision:** a subscription's endpoint is chosen by the person's browser, so the API accepts only HTTPS URLs on the known push-service hosts (Google FCM, Mozilla, Apple, Windows), port 443, no credentials: otherwise a user could register an internal address and make the server call it (SSRF). Each subscription is bound to the login session that created it and is deleted when that session ends (logout, logout everywhere, disabled account) or is found expired at send time; the client renews its subscription after each sign-in. Endpoint and keys are sealed with the master key (`push:<id>` AAD) with a keyed hash for lookup, and the VAPID private key is sealed (`vapid:private`). To reach the vendors the API container joins the `edge` network (outbound only; nothing new is published).
**Trade-off:** a new vendor host needs a code change; the API container is no longer completely cut off from the internet (the code only ever contacts the allow-listed hosts).

## ADR-063: A small hand-written service worker instead of a PWA plugin (2026-10-11)

**Decision:** `apps/web/public/sw.js` (about 130 lines, tested in a sandbox) instead of Workbox/`vite-plugin-pwa`. It caches only the hashed files in `/assets` and the last page shell and ignores everything else, so no message, name or file is ever kept by the browser's cache; page loads are network-first so a release is never hidden by a stale cache. Auto-update is implicit (hashed names, no-cache pages).
**Rejected:** Workbox precache (a large generated worker and a dependency tree to audit, for no benefit here); caching API responses for offline reading (messages must not sit in the browser's cache).
**Trade-off:** no offline reading; offline shows the shell only. A subscription the browser rotates by itself is only repaired the next time the app is opened.

## ADR-064: Accessibility as a checked baseline, not a one-off (2026-10-11)

**Decision:** keep WCAG 2.1 AA as the bar. axe-core (run in a real browser against every screen, dark and light, English and Persian, plus the dialogs) found: missing landmarks and headings, unnamed controls, low gold contrast in the light theme and on the rail; all fixed (zero violations). Dialog keyboard behaviour lives in one hook (`useDialog`). Motion is disabled under `prefers-reduced-motion`.
**Not done:** keyboard arrow navigation inside tab lists and the emoji grid, a screen-reader pass with a real screen reader (axe cannot judge reading order or wording), user-adjustable text size beyond the browser's zoom.

## ADR-065: Backups are encrypted with a key derived from the master key (2026-10-12)

**Context:** a backup holds usernames, password hashes, the audit log and every encrypted file. It must be unreadable and tamper-evident wherever it is stored, and restoring must not depend on yet another secret that people forget to save.
**Decision:** a streaming AES-256-GCM format (`KNB1`): a header with the key id and a random salt, then chunks of up to 1 MiB whose authentication covers the header and the chunk's length field (which carries a "last chunk" flag), with a counter nonce. The per-file key comes from HKDF over the master key and the salt (`Keyring.fileKey`). Any flipped bit, reordered, repeated, dropped or truncated chunk, extra byte, wrong master key or foreign file is refused, and a cut that re-flags an earlier chunk as the last one fails too (mutation-tested). The tool (`dist/cli.js seal|open`) runs in the API container, where the key is mounted, so no plaintext is written to disk and the host needs no crypto tools. **Restoring needs only the master key.**
**Rejected:** `age`/GPG with a separate backup key (a second secret to lose and a package to install); `openssl enc` CBC (no authentication); encrypting only the dump (the uploads folder is already encrypted per file, but the archive hides names and sizes).
**Trade-off:** whoever holds the master key can open every backup, which is the same trust boundary as the live data; losing the master key loses the backups too (documented loudly).

## ADR-066: Backups run on the host; the API only reports them (2026-10-12)

**Decision:** `./kenareham.sh backup` runs on the host (where Docker, the disk and systemd are): `pg_dump` inside the database container and a tar of the uploads volume are piped through the encryption tool into a folder that only counts as a backup once its `meta.json` exists; it is then read back completely, old ones are pruned, and the result is written to `deploy/status/backup.json`, which the API container sees read-only and shows in the admin Overview. Restore recreates the database (never a patch-up of the old one), restores the files, clears Redis (everybody signs in again) and refuses backups from a newer version. A daily systemd timer (`Persistent=true`) does the scheduling.
**Rejected:** a "run backup now" button in the admin area (the API container has neither the database tools nor the host's disk, and giving it the Docker socket would defeat the container hardening); backing up through the API.
**Trade-off:** the dashboard can show backup health but not start one.

## ADR-067: Account deletion keeps an empty shell and lets people choose what happens to their messages (2026-10-12)

**Decision:** people may delete their own account (password and, with two-step on, a code). The `users` row stays (messages, reports and the audit trail point at it) as "Deleted user" with a username nobody can type, no password and no sessions; everything personal is removed (memberships, group conversations, friends, blocks, read markers, reactions, mentions, notification devices, reset codes, two-step data). The person chooses: messages stay as "Deleted user" (so other people's conversations still make sense) or are hard-deleted with their files (the existing purge path). The platform owner and people who still own a server cannot delete (there is no ownership transfer yet).
**Rejected:** always deleting messages (breaks other people's conversations); always keeping them (no real erasure); letting administrators delete accounts (disable already exists and is reversible).

## ADR-068: Proxy trust is a hop count (2026-10-12)

**Decision:** `TRUST_PROXY` is the number of reverse proxies in front (default 1 in production: Caddy), implemented as a hop-limited trust function, so a client-supplied `X-Forwarded-For` can never choose the address used by the rate limits. `GLOBAL_RATE_PER_MIN` (default 600 per address) is configurable for load tests.
**Why:** `true` trusts the whole chain; one more container on the Docker network could then spoof its address.

## ADR-069: Supply chain: scan and update, do not pin digests (2026-10-12)

**Decision:** base images stay on tags (`postgres:16-alpine`, `redis:7-alpine`, `caddy:2.8-alpine`, `node:22-alpine`, LiveKit `v1.13.9`); CI builds the images and fails on fixable HIGH or CRITICAL findings (Trivy); Dependabot proposes weekly updates for npm packages, Dockerfiles and GitHub actions; `pnpm audit --prod` is a build step. The lockfile pins every npm package.
**Rejected:** digest pinning by hand (secure but stale without tooling; Dependabot can do it later if the owner wants it).

## ADR-070: What "1.0.0" means here (2026-10-12)

**Decision:** 1.0.0 is cut when every planned feature exists, the automated checks pass and the documentation is complete. It is **not** a claim that everything was verified on real infrastructure. Still open at release (listed in STATUS.md): the first real-server backup and restore drill, real-device voice, camera and push notifications, a first run of the CI workflow, an independent security test, and the Caddy changes (cache headers, isolation headers) which have never been run through Caddy. Stability promises (VERSIONING.md) apply from now on.

## ADR-071: Owner insights are counts and sizes, never names or text (2026-10-13)

**Decision:** capacity, activity and security figures come from aggregate queries (counts, sums, a daily failed-sign-in total in the key-value store). They never include message text, file or channel names (only server names, which the admin Servers page already shows), and failed sign-ins are not recorded per person or address. Heavy queries are cached for 30 seconds; live figures (online now, voice rooms) are not. Voice rooms are found through an index set (`voice:rooms`) rather than by scanning keys.
**Rejected:** per-user activity or "last seen" lists (surveillance of members); logging every failed sign-in with name and address (useful to attackers if the database leaks, and the audit chain should not fill up with noise).

## ADR-072: Ownership can be handed over, never taken (2026-10-13)

**Decision:** the platform owner can make another active account the owner (the old owner becomes an administrator) after re-entering the password (and authenticator code); a server owner can give the server to an active member by typing its name; a platform administrator can do the same for a server whose owner is gone. Both are audited. The old server owner keeps nothing special. There is exactly one platform owner at any time.
**Rejected:** a "claim ownership" recovery path for administrators (it would let any administrator take over the platform); automatic transfer when an owner deletes their account (an unwanted surprise for the receiver).

## ADR-073: Branding is a name, a text and a small re-encoded logo (2026-10-13)

**Decision:** name (40 characters), welcome text (300, plain text) and a logo stored in the settings table as a base64 WebP produced by the server (at most 256 px, whatever was uploaded), served from `/api/brand/logo` without a login so the sign-in page can show it. Announcements are plain text, at most 500 characters, one at a time, with an optional expiry, pushed live to every socket. Only the owner changes the brand; administrators publish announcements.
**Rejected:** uploading SVG logos (scripts), user-chosen colours or CSS (breaks the accessibility baseline), a rich-text welcome page. The installed-app name and icon stay "Kenareham" (the manifest is a static file).

## ADR-074: A server's moderators can see that server's reports (2026-10-13)

**Context:** the owner left "should moderators see reports" open in ADR-047.
**Decision:** members with ManageMessages see and handle reports about messages in their own server (list, open (audited), dismiss, delete the message); platform administrators still see every report; suspending an account stays with platform administrators; nobody can resolve a report about their own message or one they filed. Direct-message reports go to platform administrators only. The reporting dialog tells the reporter who receives it.
**Trade-off:** a reported message is now visible to more people than before (moderators of that server, who can already read the channel), so people reporting in a server channel are told so.

## ADR-075: Our own small logger, one file per kind of event (2026-10-18)

**Context:** the owner debugs a real server by pasting logs to a helper. Fastify's built-in logger mixes everything into one stream, logged almost nothing about the app's own events (sign-ins, voice, push, uploads), swallowed many failures (`.catch(() => {})`) and had no way to tie a person's error message to a log line.
**Decision:** `logging.ts`, about 300 lines, no dependency: 12 kinds (`app http admin auth security error realtime voice push files jobs client`), each in its own file in `deploy/logs`, plus `backup` and `ops` written by `kenareham.sh`. Plain `time LEVEL kind.event key=value` lines (readable, greppable, easy to paste; a stack stays on one line) instead of JSON. Buffered writes, size rotation (10 MB x 5 per kind), failure of the folder never breaks the app. Every request has a random 8-hex reference (not accepted from the client) that an `AsyncLocalStorage` writes on every line of that request, and that is returned in `X-Request-Id` and shown to people on unexpected errors. Swallowed failures now log a `warn`.
**Rejected:** pino transports (extra process and config, one stream per transport is awkward), JSON lines (harder to read when pasted into a chat), one big file (the point is to look in the right place first), a log shipping service (nothing leaves the server, ADR-001 privacy stance).

## ADR-076: What a log line may contain (2026-10-18)

**Decision:** never message text, search words, file, channel or user names, passwords, cookies, keys or tokens. The request line holds the route pattern, not the URL (query strings carry search words and codes). A failed sign-in logs the account id, or for an unknown name `name_tag` (first 8 hex of a SHA-256: the same name gives the same tag, so guessing is visible, but the name is not recoverable). Defence in depth in the formatter: values under names that look secret are replaced, long token-like strings are masked, field names must be plain words (no forged fields), values are quoted so one event stays on one line. Addresses, account ids, browser identification, room and channel ids, sizes and counts **are** written, because the owner needs them against abuse.
**Supersedes in part:** ADR-071 rejected "logging every failed sign-in with name and address". The reason was a database leak and a noisy audit chain; log files are on the server only, hold ids and addresses (not names), rotate by size, and the audit chain and the owner's Security page are unchanged (daily totals only).
**Trade-off:** someone with root on the server can read addresses and ids from the logs. They can already read the database.

## ADR-077: The log folder is a host folder, and logging fails open (2026-10-18)

**Decision:** compose bind-mounts `./deploy/logs` into the API (`/var/log/kenareham`, user 1000) so the logs survive a crashed or deleted container and can be read with `cat` when the API will not start (a named volume would need Docker to be working). `kenareham.sh` creates the folder with the right owner on every run (otherwise the Docker daemon creates it as root). If the API cannot write there it warns once and carries on with the container log; `doctor` and `diagnose` name the fix. The container log keeps `app`, `jobs`, `error` and every warning and error. Caddy, Postgres, Redis and LiveKit keep their own container logs (`kenareham.sh logs <service>`); changing the Caddyfile only to log to files was not worth another unverified Caddy change.
**Rejected:** failing to start without a writable log folder (a logging problem must never take the chat down).

## ADR-078: Browsers report their own problems, and people can copy a diagnostics block (2026-10-18)

**Context:** the owner's reported problem (a mute button that did nothing) was a browser permission, which the server can never see.
**Decision:** `POST /api/client-log` accepts short reports without sign-in (the sign-in page can break too): 30 per minute per address, 5 per request, strict field limits, written to the `client` log with the person's id when known. The app reports crashed screens (an `ErrorBoundary` replaces a blank page and shows a reference), unhandled errors and rejections (browser noise filtered, API answers the server already logged are not repeated), voice failures with the microphone and camera permission states and device counts (never device names), and failures only a proxy can cause (502/503/504, no answer). At most 10 reports per page load and the same problem once a minute. Account, Help builds the text a person copies (browser, secure page, permissions, server probes with their references, clock difference, recent events) and shows it before it is copied; a button asks the browser for the microphone or camera for a moment and says what it answered.
**Rejected:** a third-party error tracker (privacy), sending diagnostics automatically (the person chooses to copy it), recording console output (it is kept in the page's memory for the copy button only).

## ADR-079: Test the network before installing, and say what a failure means (2026-10-18)

**Context:** the owner's server may be in a country that Docker Hub refuses, and a fresh VPS has unreliable DNS or no package lists. The first real install ended in the middle of a build with an error from Docker or pnpm that a non-developer cannot read.
**Decision:** before anything is installed the setup tests each download site the installation needs (a status probe: nothing or 403/451 is a failure; Docker Hub's normal 401 is fine) and stops with a plain explanation, unless `--skip-network-check`. A failed `docker compose up --build` is scanned for a short list of known causes and gets one next step each. The DNS check runs before the first change. fail2ban installs the module its backend needs and can never stop the installation. Public-mode LiveKit keeps asking a STUN server for its address by default; `--node-ip` replaces that.
**Rejected:** bundling a mirror list (mirrors come and go and are third parties), failing hard on STUN problems (most servers have no problem), a retry loop around the build (hides the cause).

## ADR-080: One Caddyfile for both modes, without an empty directive (2026-10-18)

**Context:** `tls {$KENAREHAM_TLS:}` worked in LAN mode and crashed Caddy in public mode (an empty `tls` is a syntax error). Environment placeholders are replaced in the text before Caddy parses it, so an empty value must leave something valid behind.
**Decision:** the mode-dependent part moves to the global options block as a line that is either blank (public: automatic Let's Encrypt, nothing to say) or `local_certs` (LAN: Caddy's own certificate authority for every site). Compose derives it from the existing `.env` value (`${KENAREHAM_TLS:+local_certs}`), so nothing in `.env` or the installer changes and existing LAN installations survive an update. A rule for the future: never leave a directive that needs an argument to an optional placeholder. CI validates the file with the real Caddy image in both modes, and the setup says so when Caddy is in a restart loop.
**Rejected:** two Caddyfiles chosen by mode (drift), a generated Caddyfile (one more generated file to go stale), an `import` of a possibly empty file (unverified behaviour).

## ADR-081: People and servers can be reported; the reporter can follow their reports (2026-10-25)

**Context:** the owner found no reporting for members on a phone (the Report button was in a hover-only toolbar) and wanted members to report people and servers too, a page with their reports, and a better queue for administrators.
**Decision:** three kinds of report in the same table and queue. A person report copies only the person's names (no messages: to show a message, the member reports that message), a server report the server's name and size; both go to **platform administrators only**, because a server's moderators may be the people reported. Members can only report someone they share a server or a conversation with, or a friend; otherwise the answer is the same 404 as for an unknown id (reports cannot be used to probe who exists). One open report per reporter and target; a new one is possible after it was handled. Categories come from a fixed list so the queue can be filtered. "My reports" shows kind, category, status and dates, never the moderator's note or name (the reporter is told whether action was taken, not what). An open report can be withdrawn; withdrawn reports leave the queue and the person's count.
**Rejected:** reports about people anyone can file without knowing them (abuse of the queue, probing), showing moderators' notes to reporters (they are written for other moderators), letting server moderators handle person reports from their server (conflict of interest), free-text categories.

## ADR-082: Every message action is in a "⋯" menu (2026-10-25)

**Decision:** each message carries a "⋯" button that opens a menu with every action (reactions, reply, thread, edit, copy text, delete, report the message, report its author). On touch screens the button is always visible and a long press opens the same menu as a bottom sheet; with a mouse the hover toolbar stays as a shortcut and the extra button appears only on keyboard focus; the menu follows the menu pattern (arrow keys, Home, End, Escape returns focus) and closes when the list scrolls.
**Rejected:** making the hover toolbar always visible (clutter on desktop), relying on the phone's own long-press menu (it offers copy, not our actions).

## ADR-083: Statistics: computed when asked, plus small daily snapshots (2026-10-25)

**Decision:** per-day counts that the data itself remembers (messages, people who wrote, new accounts, servers, reports) are grouped on request for 7/30/90/365 days and the period before; what the data cannot tell later (how many were online at once, database and file size, account total) goes into `stat_days`: written hourly by the maintenance job, peaks sampled every 10 minutes and kept with `greatest()`. Counts and sizes only, and server names (already on the admin Servers page); never names of people, never text. A CSV export for the owner's own spreadsheets. Charts are single-series columns with one gold per theme that passes the chart colour checks (dark theme `#b38d26`, a step darker than the accent; light `#8a6500`); a year is drawn week by week.
**Trade-offs:** days before 1.3.0 have no peaks or sizes; retention deletes old messages, so old days count fewer (the page says so); "people who wrote" in a week is shown as the busiest day, because distinct people cannot be added up from days.
**Rejected:** an analytics service or tracking script (privacy), per-person activity (surveillance of members, ADR-071).

## ADR-084: End-to-end encryption: one key pair per person, a key per conversation and generation (2026-10-25)

**Context:** the owner asked for an end-to-end option, with a recovery key for new devices, for messages only, and with safety numbers (ADR-030 had reserved it for direct messages chosen at creation).
**Decision:** Web Crypto only (no library, no new dependency, the same code in the browser and in the tests). Every person has one ECDH P-256 key pair made in their browser; the private key stays in the browser as a non-extractable key (IndexedDB) and the server keeps a backup locked with PBKDF2-SHA256 (600,000 rounds; the server refuses fewer than 310,000) + AES-256-GCM, bound to the account id. Every conversation has a random AES-256-GCM key per "epoch", wrapped for each person with ECDH -> HKDF-SHA256 (salt binds conversation and epoch) and AES-GCM whose additional data names conversation, epoch, recipient and wrapper. Messages are AES-GCM with additional data `msg|v1|conversation|epoch|sender`, so the server cannot move a message to another conversation or put it under another name. The plaintext is JSON `{t}` so a later version can add fields.
**Trade-offs (written in SECURITY.md):** no forward secrecy inside an epoch (a stolen private key opens that person's past keys), one key per person rather than per device, the server could hand out a wrong public key (that is what safety numbers are for), the server sees who talks to whom and when.
**Rejected:** a Signal-style double ratchet (much more code and state for a small community, and multi-device history would need key sharing anyway), a crypto library (supply chain; Web Crypto covers it), per-device keys (each new device would need every old conversation key re-shared).

## ADR-085: A new key is made by a browser, the first one to arrive wins (2026-10-25)

**Decision:** the server only marks a conversation `e2ee_rotate` when its people change (join, leave, removal, account deletion) or someone resets their keys. The next browser of a member that opens it makes a new key for exactly the current people and sends it with `epoch = current + 1`; the server checks the set is complete and made for everyone's current key version, and stores it with a conditional update, so of two browsers rotating at once exactly one wins and the other loads the winner's key. A conversation is created with epoch 0 and the mark set, because the key's binding includes the conversation id that only exists after creation; the creating browser makes epoch 1 right away. Sending is refused while a new key is due (409 `e2ee_rotate_needed`) or with an old epoch (409 `e2ee_epoch_moved`); the app reloads and retries once.
**Rejected:** the server choosing who rotates (a person may not be online), creating the conversation and the first key in one call (the id is not known to the browser beforehand; a client-chosen id was possible but adds a second id path).

## ADR-086: The recovery key, and what signing out means (2026-10-25)

**Decision:** the default lock is a generated recovery key (32 characters from an alphabet without look-alikes, in groups of four, about 157 bits) that the person must confirm they saved; an own passphrase (at least 12 characters) is the alternative. Signing out removes the key from the browser (a shared or lost device keeps nothing), so the person types the recovery key again after signing in. Lost recovery key: reset with the account password; earlier private messages are then unreadable for that person, and everyone in their conversations gets a key-change warning.
**Rejected:** keeping the key after sign-out (convenient, but a shared computer would keep the means to read), administrator recovery (would defeat the purpose), deriving the key from the account password (password resets by an administrator would then lose or expose it).

## ADR-087: What private conversations do without (2026-10-25)

**Decision:** text only. No files (attachments would need their own end-to-end format and thumbnails made in the browser), no search (the server's blind index needs the words), @mentions stay plain text (the server cannot see them), no push text (already generic). Reports carry the text the reporter's app shows, flagged `supplied`, because the server cannot read or verify it; the admin queue says so. Safety numbers: SHA-512 over both ids and public keys, 12 groups of 5 digits; a "verified" mark and the last seen key per person are kept in the browser (localStorage), and a changed key shows a warning in the conversation. Calls stay hop-by-hop encrypted (LiveKit end-to-end is a separate later option).

## ADR-088: Smoother calls without touching the call path (2026-10-25)

**Context:** calls work on the owner's VPS; the owner asked for smoother and faster calls without risking that.
**Decision:** browser-only changes, no change to LiveKit's configuration, ports, TURN or the setup: load the call library early when a call is likely and in parallel with the token; show LiveKit's own reconnection as "Reconnecting…" instead of silence; show weak or lost connections per person from LiveKit's quality reports; capture 540p on phones and narrow windows; log reconnects and weak own connections to the `client` log. Audio settings were left alone: LiveKit already sends redundant audio and skips silence by default.
**Deferred (they change the network path, so they need their own test on the server):** TURN over TLS on port 443 for networks that block UDP and unusual ports; a fixed `node_ip` instead of the STUN lookup; acquiring the microphone while connecting.

## ADR-089: Screen sharing quality is chosen by the person sharing (2026-10-25)

**Context:** the owner wants people to watch a movie together; LiveKit's default screen share is 1080p at 15 fps and 2.5 Mbit/s, choppy for films, and its sound went through voice processing.
**Decision:** a dialog before sharing with presets named by purpose (movie 1080p/30, fast motion 1080p/60, text 1080p/15 sharp) and a custom choice of resolution (720p, 1080p, 1440p, screen up to 4K) and frame rate (5, 15, 24, 30, 60), plus whether to send sound. Bitrate follows pixels x frame rate (0.08 bit per pixel and frame, 0.8 to 12 Mbit/s). Motion presets keep the frame rate under congestion (`maintain-framerate`), text keeps resolution. Shared sound is 128 kbit/s stereo with echo cancellation, noise suppression, gain control, DTX and RED off. The half-size simulcast layer LiveKit adds lets weak viewers follow; full screen gets the sharp layer. Choosing is per person and remembered in their browser.
**Trade-offs:** each viewer downloads the full bitrate from the server (10 people watching 1080p/30 is about 50 Mbit/s out of the VPS); there is no platform-wide cap yet. Phones cannot share a screen from a browser. Browsers only offer sound for a tab or the whole screen (Windows/ChromeOS; macOS: tabs only), not for one app window.
**Rejected:** a server-side quality cap now (the owner asked for choice; a cap can be added as a platform setting if bandwidth becomes a problem), changing quality while sharing without asking again (the browser has to ask which screen again for most changes).

## ADR-090: Movie-night bundle: per-viewer volume, theater view, a site-wide ceiling (2026-10-25)

**Decision:** each viewer sets the volume of shared sound apart from voices (HTML media volume per audio element, by LiveKit track source); theater view is a layout switch, not a different room; the administrators set the highest share resolution and frame rate, the app clamps what it sends and says why, and the admin page estimates what shares make the server send from the bitrates the apps report.
**Trade-offs:** the ceiling and the estimate trust the app (a modified app could send more or report less; LiveKit itself has no per-track bitrate cap to enforce it); phones may ignore element volume.
**Rejected:** measuring real egress from LiveKit (needs LiveKit's metrics endpoint wired into the API: more moving parts on the server).

## ADR-091: Chat speed: memory per tab, and a polling fallback (2026-10-25)

**Decision:** recently opened feeds are kept in memory (30 x 100 messages), shown instantly and replaced by the server's page; never written to disk (privacy; end-to-end ciphertext stays ciphertext in it), emptied on sign-out. Socket.IO falls back to long-polling when WebSockets fail.
**Rejected:** IndexedDB message cache (survives the tab: would keep other people's messages on shared devices), a service-worker API cache (ADR-062 keeps API data out of the worker).

## ADR-092: Polls, pins, nicknames, sounds, push to talk (2026-10-25)

**Decision:** a poll is a message (the question is its text, so replies, mentions, notifications, reports and deletion work unchanged) with sealed answers; votes are anonymous in the app (counts and the viewer's own choice only) but stored per person so a vote can be changed, and deleted with the account; no polls in end-to-end conversations; no editing a poll. Pins: moderators in servers, anybody in conversations, 50 per channel, thread replies not pinnable. Nicknames: each member sets their own (no moderator override yet). Sounds and ringing are generated in the browser (no files, nothing fetched) and are per-device preferences. Push to talk mutes the actual microphone between presses while the person's "muted" state (what others see in the room list) stays as they chose it, so pressing the key does not announce anything to the server.
**Rejected:** fully anonymous votes without per-person rows (one person could vote many times), polls in private conversations with plaintext answers on the server (would break the promise of ADR-084).

## ADR-093: Patient package downloads, a build cache and an optional npm mirror (2026-10-26)

**Context:** the owner's server (probably in Iran) timed out downloading packages from `registry.npmjs.org` while building 1.5.0; every version change invalidates Docker's layer cache for `pnpm install`, so each update downloads everything again.
**Decision:** pnpm in the Dockerfiles waits up to 10 minutes per download, retries 5 times with growing pauses and fetches 4 packages at a time; its store lives in a BuildKit cache mount (shared by the two images, locked), so a retry continues instead of starting over; `NPM_REGISTRY` in `.env` (set with `./kenareham.sh npm-mirror`) is passed as a build argument and used for the packages and for downloading pnpm itself (corepack). The lockfile holds no tarball URLs, so a mirror serves the same packages, still checked against the lockfile's integrity hashes.
**Trade-offs:** a mirror supplies the code that is built: use only one you trust (the integrity hashes in the lockfile protect against changed packages, not against a mirror that is unavailable). The cache mount needs BuildKit, which current Docker uses by default; no `# syntax` line, because that would download a Dockerfile frontend image from Docker Hub.
**Rejected:** vendoring all packages into the release tarball (much larger downloads for everybody and native packages differ per platform), building images elsewhere and pushing them to a registry (the owner would need a registry the server can reach).

## ADR-094: pnpm comes from npm, not corepack, in the images (2026-10-26)

**Context:** corepack downloaded pnpm with one request and no retry; on the owner's server that request hung for 5 minutes and failed the build before any package was fetched. It also ran inside the `pnpm install` layer, so every update downloaded pnpm again.
**Decision:** both Dockerfiles run `npm install -g pnpm@9.15.4` in a layer right after the network settings (npm uses the same `npm_config_*` retries, timeouts and registry/mirror, and checks the package's integrity from the registry metadata); that layer only changes when the registry setting changes. The version stays equal to `packageManager` in package.json. `kenareham.sh update` probes `<registry>/pnpm` for 20 s before building.
**Rejected:** shipping the pnpm tarball inside the release (one more binary to keep current), Node's standalone pnpm installer script (fetches from GitHub, also slow from the owner's network).
