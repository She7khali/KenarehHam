# Repository structure

Only files that exist today are listed as present. Planned items are marked *(planned)*. Update this file whenever a file or folder is added, removed, moved or repurposed.

```
.
├── README.md                  What Kenareham is, one-command install, links to the guides
├── CLAUDE.md                  Rules + maintenance protocol for Claude (auto-read)
├── CHANGELOG.md               Per-version change log with weight tags
├── package.json               Root: workspace scripts, version source of truth (1.3.0)
├── pnpm-workspace.yaml        Workspaces: apps/*, packages/*
├── pnpm-lock.yaml             Lockfile
├── tsconfig.base.json         Shared strict TS config
├── .gitignore / .gitattributes / .dockerignore
├── .env.example               Template for .env (mode, domain, TLS); `kenareham.sh clamav on` adds COMPOSE_PROFILES/CLAMAV_HOST
├── .claude/launch.json        Dev servers for the in-app browser: kenareham-api (:3000), kenareham-web (:5173)
├── docker-compose.yml         Prod stack: caddy(+web), api (+uploads volume), postgres, redis, livekit, optional clamav (profile `clamav`) (UNVERIFIED, no Docker on dev PC)
├── setup-server.sh            ONE-COMMAND server setup: input validation, preflight (ports, clock, swap, leftover data), Docker, firewall, fail2ban, auto-updates, config, build, start, health wait, token, final doctor (dry-run + simulation tested; first real-server run done, hardened version not yet re-run on a real server)
├── install.sh                 Configuration only: mode/domain, secrets (dir 700, files 644), .env, livekit.yaml; non-interactive via env (tested for real)
├── kenareham.sh               Day-to-day tool: status, logs, update, token, doctor, diagnose (known-problem log scan), **report** (one redacted block for a bug report, saved in reports/), **log** (list, read, find, follow the log files), backup / backup-list / backup-verify [--deep] / restore / backup-schedule (encrypted backups, ADR-065/066), update (backup first), ca, clamav on/off/status, up/down/restart
├── scripts/
│   ├── bump-version.mjs       Syncs the version across all package.json files (--dry to preview)
│   ├── make-icons.mjs         Draws the app icons into apps/web/public (uses sharp from apps/api)
│   └── loadtest.mjs           Load test: test accounts, WebSocket chat at a chosen rate, delivery-time report, cleanup
├── .github/
│   ├── workflows/ci.yml       CI: lint, test, build, audit, ShellCheck, compose check, image build + Trivy (not yet run on a runner)
│   └── dependabot.yml         Weekly dependency, Dockerfile and action updates
├── deploy/
│   ├── caddy/Caddyfile        Reverse proxy, security headers, CSP, TLS modes, /api + /socket.io + /rtc proxy, SPA fallback, internal :8081 listener for LiveKit RoomService
│   ├── caddy/Dockerfile       Caddy image that also contains the built web app (/srv)
│   ├── livekit/               livekit.yaml is generated here by install.sh (git-ignored)
│   ├── status/                backup.json written by ./kenareham.sh backup, mounted read-only into the API (git-ignored; .gitkeep tracked)
│   ├── logs/                  the API's log files, one per kind of event (app, http, auth, ...), plus backup.log and ops.log from kenareham.sh; created by the scripts, owned by user 1000, git-ignored (docs/LOGGING.md)
│   └── secrets/               Generated secrets (git-ignored; only .gitkeep tracked)
├── packages/
│   └── shared/                Code shared by api and web (pure TypeScript, no runtime deps)
│       └── src/
│           ├── permissions.ts       Permission bitfield, computePermissions (owner/admin/roles/overwrites)
│           ├── permissions.test.ts  13 tests: permissions + search normalization
│           ├── search-normalize.ts  normalizeForSearch, tokenize (Persian/Arabic folding)
│           ├── reports.ts           REPORT_CATEGORIES and the report target type (shared by the API and the app)
│           ├── e2ee.ts (+test)      end-to-end crypto (Web Crypto): identity, backup with recovery key, conversation keys, messages, safety numbers
│           └── index.ts             Re-exports
├── apps/
│   ├── api/                   Backend: Fastify 5 + zod + Drizzle
│   │   ├── package.json       scripts: dev (tsx watch), build (tsup), start, test, lint, db:generate
│   │   ├── Dockerfile         Multi-stage prod image (node:22-alpine, non-root, healthcheck) (UNVERIFIED)
│   │   ├── tsup.config.ts     Bundles to dist/main.js; bundles @kenareham/shared, keeps PGlite external
│   │   ├── drizzle.config.ts  drizzle-kit config
│   │   ├── vitest.config.ts   Test config (each file boots its own PGlite)
│   │   ├── drizzle/           Generated SQL migrations (0000_init, 0001_servers_and_messages, 0002_rich_chat, 0003_direct_messages, 0004_friends, 0005_push, 0006_reporting_and_stats, 0007_end_to_end_encryption, 0008_pins_polls_nicknames + meta/). Commit them.
│   │   └── src/
│   │       ├── main.ts              Entry: load config, start, print setup token, graceful shutdown
│   │       ├── bootstrap.ts         createRuntime(): db + kv + keyring + sessions + hasher -> AppContext
│   │       ├── config.ts            loadConfig, readSecret (NAME_FILE), refuses insecure production config
│   │       ├── context.ts           AppContext / ReqMeta types
│   │       ├── app.ts               buildApp(): hooks (flood limit, CSRF origin), error handler, route registration
│   │       ├── realtime.ts          Socket.IO: auth by cookie, rooms, subscribe checks, revalidation, presence, typing
│   │       ├── realtime-types.ts    Realtime interface + no-op default used by services/tests
│   │       ├── crypto.ts            Keyring: AES-256-GCM seal/open, HKDF, rotation, blind index (+ .test.ts)
│   │       ├── audit.ts             writeAudit (hash chain, advisory lock), verifyAuditChain, stableStringify
│   │       ├── kv.ts                KV interface + MemoryKV (dev/tests) + RedisKV (prod)
│   │       ├── db/schema.ts         Drizzle tables (25): users, referral_codes, referral_uses, password_resets, settings, audit_log, servers, server_members, roles, member_roles, channels, channel_overwrites, server_invites, server_bans, messages, read_states, message_reactions, message_mentions, threads, attachments, search_tokens, reports, dm_participants, user_blocks, friendships
│   │       ├── db/client.ts         openDb(): node-postgres (prod) or PGlite (dev/tests); migrate()
│   │       ├── lib/ids.ts           newId (ULID-style), randomCode, randomToken, sha256Hex
│   │       ├── lib/errors.ts        HttpError helpers, isUniqueViolation
│   │       ├── security/password.ts Argon2id hasher + strength rules + dummy verify
│   │       ├── security/sessions.ts SessionService (cookie "<sid>.<secret>", hashed secret, idle/absolute timeouts)
│   │       ├── security/rate-limit.ts hit/assertBelow/recordFailure, login limit helpers
│   │       ├── security/totp.ts     RFC 6238 TOTP, base32, otpauth URL
│   │       ├── services/common.ts   DTOs (toUserDto), settings helpers, zod field schemas, codeKey
│   │       ├── services/auth.ts     register, login, login 2FA, change/reset password, 2FA setup/enable/disable
│   │       ├── services/setup.ts    first-owner bootstrap token + completeSetup
│   │       ├── services/admin.ts    overview, referral codes, users, audit, settings, role rules, can-create-servers
│   │       ├── services/access.ts   MemberCtx loading, server/channel permission evaluation (with category inheritance), hierarchy helpers
│   │       ├── services/access.test.ts mergeOverwrites unit tests
│   │       ├── services/servers.ts  servers, members, kick/ban, roles (+order), channels, overwrites, invites, admin server list
│   │       ├── services/messages.ts send/list/edit/delete/mark-read, replies, mentions, DTO assembly (encrypted bodies)
│   │       ├── services/reactions.ts add/remove reactions (max 20 distinct), emoji validation
│   │       ├── services/threads.ts create thread, list thread messages
│   │       ├── services/uploads.ts upload pipeline: sniff, scan policy, sharp re-encode, encrypt, download
│   │       ├── services/attachments.ts attachment DTOs, claiming, blob cleanup
│   │       ├── services/search.ts blind-index search + reindexAll
│   │       ├── services/reports.ts report a message, a person or a server; my reports and withdrawing; moderator scope (message reports of their server only); admin queue with filters, history, per-kind actions (audited)
│   │       ├── services/polls.ts   polls: checks, sealed answers, DTOs with counts and the viewer's own answers
│   │       ├── services/message-extras.ts pin / unpin / list pins, vote, close a poll
│   │       ├── services/e2ee.ts    end-to-end encryption: my keys and backup, public keys of people I know, conversation keys, rotation checks
│   │       ├── services/stats.ts   statistics: per-day counts computed on request, daily snapshots and 10-minute peaks in stat_days, CSV
│   │       ├── services/dms.ts     direct messages: open/create, groups, hide, blocks, people search, send hooks
│   │       ├── services/friends.ts friend requests, friendships, block and shared-server helpers
│   │       ├── services/voice.ts   voice/video: join + token, presence, heartbeat, moderation, revocation, DM call ring
│   │       ├── livekit.ts          VoiceAdmin interface + LiveKit RoomService client (mute, disconnect)
│   │       ├── storage.ts          BlobStore (encrypted blobs on disk, GC listing)
│   │       ├── scanner.ts          clamd INSTREAM client (optional antivirus)
│   │       ├── jobs.ts             hourly in-API jobs: retention purge, upload/orphan GC, old reports
│   │       ├── logging.ts          the logger: 12 log kinds, one file each (rotation, redaction, `requestContext` adds req/user to every line), `errFields`, `tag`; logging.test.ts
│   │       ├── lib/content.ts      mention extraction, snippets, search words, reserved usernames
│   │       ├── http/guards.ts       cookie helpers, requireAuth / requireAdmin
│   │       ├── http/routes-public.ts  /health, /public-config, /setup, /client-log (problems reported by browsers)
│   │       ├── http/routes-auth.ts    /auth/* endpoints
│   │       ├── http/routes-servers.ts /me/servers, /servers/*, /channels/*, /invites/*, /messages/*
│   │       ├── http/routes-admin.ts   /admin/* endpoints
│   │       ├── http/routes-dms.ts     /dms/*, /friends/*, /people, /me/blocks/*
│   │       ├── http/routes-voice.ts   /voice/*, /servers/:id/voice
│   │       ├── http/routes-push.ts    /push/*, /me/notifications
│   │       ├── backup.ts            encrypted backup stream format (KNB1): sealStream / openStream
│   │       ├── cli.ts               `node dist/cli.js seal|open`: stdin to stdout, runs in the API container for ./kenareham.sh backups
│   │       ├── services/account.ts  self-service account deletion
│   │       ├── services/insights.ts  owner insights: storage and capacity, activity, account security (counts only)
│   │       ├── services/site.ts      brand (name, welcome, logo) and the announcement
│   │       ├── services/backup-status.ts  reads deploy/status/backup.json for the admin Overview
│   │       ├── push.ts              PushSender interface, WebPushSender (web-push), isAllowedPushEndpoint (allow-list), VAPID key generation
│   │       ├── services/push.ts     VAPID identity (sealed), subscribe/unsubscribe, preferences, notify()/deliver() with throttle and active-user skip
│   │       └── test/                chat-extras.test.ts (pins, polls, nicknames), e2ee.test.ts (keys, ciphertext only, refusals, groups and rotation, reset, deletion), reporting.test.ts (people, servers, my reports, filters, moderator scope), stats.test.ts (statistics, snapshots, CSV), logging.test.ts (what is and is never logged); helpers.ts (+makeWorld), fakes.ts (multipart helper, fake clamd) + register, auth, admin, servers, messages, realtime, rich, uploads, search, reports, jobs, activity, dms, friends, voice, push, account, owner-panel, proxy tests (fakes.ts has FakeVoiceAdmin; the test KV has a movable clock) (PGlite + real sockets). Unit tests sit beside source: crypto, lib, totp, access
│   ├── web/                   React 19 + Vite SPA (public/: manifest.webmanifest, sw.js, icons, generated by scripts/make-icons.mjs)
│   │   ├── index.html, vite.config.ts (dev proxy /api and /socket.io -> :3000, /rtc -> LiveKit :7880), tsconfig.json
│   │   └── src/
│   │       ├── main.tsx / App.tsx   Bootstrap, providers, routes + guards (setup redirect, admin gate)
│   │       ├── api.ts               fetch wrapper, ApiError, DTO types
│   │       ├── auth.tsx             AuthProvider/useAuth (me + public-config queries, logout)
│   │       ├── i18n.ts, theme.ts    i18next (en/fa, RTL), dark/light
│   │       ├── diagnostics.ts       browser-side memory of recent trouble, problem reports to /api/client-log, global error handlers, the diagnostics text, microphone/camera check; diagnostics.test.ts
│   │       ├── chat/MessageMenu.tsx  the "⋯" menu of a message (every action; keyboard, long press, bottom sheet on phones)
│   │       ├── e2ee/                end-to-end encryption in the browser: keystore.ts (IndexedDB key, seen/verified keys), E2eeProvider.tsx (status, setup, unlock, reset), conversation.ts (+test: keys, rotation, encrypt/decrypt), E2eeUI.tsx (Account card, unlock dialog, safety numbers, conversation hooks)
│   │       ├── chat/ChatExtras.tsx  poll card and new-poll dialog, pinned-messages list, nickname dialog
│   │       ├── chat/SoundEvents.tsx message chimes from live events; sounds.ts (+test): Web Audio chime and ring, sound preferences
│   │       ├── chat/ReportDialog.tsx one report dialog for a message, a person or a server (category list, details, who sees it)
│   │       ├── components/ReportView.tsx  report status/kind labels and the reported content (shared by the admin queue and moderators)
│   │       ├── components/ColumnChart.tsx single-series column chart (hairline grid, hover and arrow-key readout)
│   │       ├── pages/account/MyReports.tsx  Account, My reports (status of what I reported, withdraw)
│   │       ├── pages/admin/Statistics.tsx, statsSlots.ts (+test)  Admin, Statistics (tiles, charts, busiest servers, table, CSV)
│   │       ├── components/ErrorBoundary.tsx  the screen shown instead of a blank page when a page crashes (reference + copy diagnostics)
│   │       ├── pages/account/Support.tsx     Account, Help: diagnostics block to copy, microphone and camera check
│   │       ├── i18n.test.ts         Locale key/placeholder parity tests
│   │       ├── i18n-usage.test.ts   Every t('key') used in source exists in en.json
│   │       ├── socket.tsx           SocketProvider: one WebSocket, presence set, server/servers.changed/mention/report.new -> cache invalidation
│   │       ├── chat/                Chat application: AppShell (rail + unread/mention badges, user menu, PageFrame), ServerView (sidebar, members, side panels), ChatView (timeline, read tracking, jump-to-message), MessageItem, Composer (attachments, mention autocomplete, reply bar), RichText + rich.ts (safe markdown-lite parser, tested), EmojiPicker/emoji.ts, ThreadPanel, SearchPanel, DmView (conversation list + Friends tab, new message/group dialog, details panel), FriendsPanel + useFriends (friend requests), dm.ts (title/channel adapters, tested), useMessages (reducer + live events, tested), useMessageActions, Modals (join/create/invite/channel/member/report), ServerSettings (roles, channels+overwrites, invites, bans, retention)
│   │       ├── styles.css           All styling (CSS variables, logical properties for RTL)
│   │       ├── locales/en.json, fa.json
│   │       ├── voice/               VoiceProvider (LiveKit room, heartbeat, controls, devices), VoiceUI (dock, stage, tiles, controls, device dialog, join, incoming call), VoiceChannelView, callTuning.ts (+test: weak-connection mark, phone capture size, screen-share presets, bitrate, options and ceiling, push-to-talk and volume settings)
│   │       ├── components/ui.tsx    TextField, Alert, Modal, CopyButton, error translation, fmtDate
│   │       ├── components/Prefs.tsx Language + theme switchers
│   │       ├── components/AnnouncementBanner.tsx, format.ts  the announcement bar; byte and number formatting
│   │       ├── chat/TransferServer.tsx, ModReports.tsx  hand a server over; moderators' report queue
│   │       ├── components/lazyRoute.tsx  lazy-loaded page with a loading text
│   │       ├── components/useDialog.ts   dialog keyboard behaviour (focus in, Tab trap, Escape, focus back)
│   │       ├── pwa/                 register.ts (service worker, production only), install.ts (install prompt hook), push.ts (subscribe/sync), badge.ts (icon + title unread count), sw.test.ts (rules of public/sw.js)
│   │       └── pages/
│   │           ├── AuthPages.tsx    Login (+2FA), Register, Setup, ResetPassword
│   │           ├── Home.tsx         HomePage + JoinPage (/join/<code>)
│   │           ├── Account.tsx      Profile, password, 2FA (QR), sessions, appearance, notifications tab
│   │           ├── account/Notifications.tsx  push on/off for this device, per-kind switches, test, install app
│   │           ├── admin/Capacity.tsx, SecurityPage.tsx, SitePage.tsx  owner panel: capacity + activity cards, security overview and hand-over, brand and announcement
│   │           ├── account/DeleteAccount.tsx  "delete my account" danger zone and dialog
│   │           └── admin/           AdminLayout, Overview, Referrals, Users, Servers, AuditAndSettings, Reports (M3)
│   └── worker/                (planned, not needed yet: retention and cleanup jobs run inside the API, ADR-046) push, backups
└── docs/
    ├── README.md              Index of memory docs
    ├── INSTALL.md             Server installation guide (setup-server.sh, LAN mode, troubleshooting)
    ├── STATUS.md              Current state and next steps
    ├── STRUCTURE.md           This file
    ├── ARCHITECTURE.md        Services, flows, security design, data model
    ├── API.md                 HTTP endpoint reference
    ├── DECISIONS.md           Decision log (ADR-style)
    ├── VERSIONING.md          Version scheme by update weight
    └── PLAN.md                Copy of the owner-approved master plan
```

## Where to find things

| Looking for | Go to |
|---|---|
| Permission logic | `packages/shared/src/permissions.ts` |
| Encryption / blind index | `apps/api/src/crypto.ts` |
| Login, register, 2FA logic | `apps/api/src/services/auth.ts` |
| Brute-force limits | `apps/api/src/security/rate-limit.ts` |
| Session handling | `apps/api/src/security/sessions.ts`, `http/guards.ts` |
| Admin operations and platform role hierarchy | `apps/api/src/services/admin.ts` |
| Server permissions / who can see what | `apps/api/src/services/access.ts` |
| Server, role, channel, invite logic | `apps/api/src/services/servers.ts` |
| Message encryption + rules | `apps/api/src/services/messages.ts` |
| Realtime access control | `apps/api/src/realtime.ts` |
| Uploads, encryption of files, ClamAV policy | `apps/api/src/services/uploads.ts`, `storage.ts`, `scanner.ts` |
| Reports, search, retention jobs | `services/reports.ts`, `services/search.ts`, `jobs.ts` |
| Push notifications and the installable app | `push.ts`, `services/push.ts`, `http/routes-push.ts`, `apps/web/public/sw.js`, `apps/web/src/pwa/`, `pages/account/Notifications.tsx` |
| Direct messages (service, routes, UI) | `services/dms.ts`, `http/routes-dms.ts`, `apps/web/src/chat/DmView.tsx`, `dm.ts` |
| Pins, polls, nicknames | `apps/api/src/services/message-extras.ts`, `services/polls.ts`, `services/servers.ts` (`setNickname`), `apps/web/src/chat/ChatExtras.tsx` |
| Sounds, push to talk, volumes, theater view | `apps/web/src/sounds.ts`, `chat/SoundEvents.tsx`, `voice/VoiceProvider.tsx`, `voice/VoiceUI.tsx`, `voice/callTuning.ts` |
| End-to-end encryption (crypto, server rules, browser) | `packages/shared/src/e2ee.ts`, `apps/api/src/services/e2ee.ts`, `apps/web/src/e2ee/` |
| Voice and video (token, presence, moderation, UI) | `services/voice.ts`, `livekit.ts`, `http/routes-voice.ts`, `apps/web/src/voice/` |
| Friends (requests, rules, UI) | `services/friends.ts`, `apps/web/src/chat/FriendsPanel.tsx`, `useFriends.ts` |
| Chat UI pieces (message, composer, thread, search, rich text) | `apps/web/src/chat/` (`MessageItem`, `Composer`, `ThreadPanel`, `SearchPanel`, `rich.ts`, `useMessages.ts`) |
| Colours / theme | `apps/web/src/styles.css` (CSS variables at the top) |
| Reports (people, servers, messages) and statistics | `apps/api/src/services/reports.ts`, `services/stats.ts`, `apps/web/src/chat/ReportDialog.tsx`, `MessageMenu.tsx`, `pages/admin/Reports.tsx`, `Statistics.tsx`, `pages/account/MyReports.tsx` |
| Audit hash chain | `apps/api/src/audit.ts` |
| Logs, request references, bug reports (server side) | `apps/api/src/logging.ts`, `app.ts` (request hooks, error handler), `kenareham.sh` (`log`, `report`), docs/LOGGING.md |
| Browser-side error reporting and the Help tab | `apps/web/src/diagnostics.ts`, `components/ErrorBoundary.tsx`, `pages/account/Support.tsx` |
| DB tables / migrations | `apps/api/src/db/schema.ts`, `apps/api/drizzle/` |
| Endpoint list | `docs/API.md` |
| UI strings (add both languages!) | `apps/web/src/locales/en.json`, `fa.json` |
| TLS modes / security headers | `deploy/caddy/Caddyfile` |
| Secret generation | `install.sh` |
| Whole-server setup / firewall / Docker install | `setup-server.sh` (guide: `docs/INSTALL.md`) |
| Managing a running server | `kenareham.sh` |
| Category -> channel permission inheritance | `apps/api/src/services/access.ts` (`mergeOverwrites`) |
| Container hardening | `docker-compose.yml` (`x-hardened` anchor) |
| Version bump | `scripts/bump-version.mjs` |

## Naming conventions

- Workspace packages are `@kenareham/<name>`.
- Tests sit next to source as `*.test.ts` (Vitest); API integration tests live in `apps/api/src/test/`.
- Secrets live only in `deploy/secrets/` and are mounted as Docker secrets.
- Schema change workflow: edit `db/schema.ts`, run `corepack pnpm@9.15.4 --filter @kenareham/api db:generate`, commit the new SQL in `apps/api/drizzle/`.
- Every new UI string goes in BOTH locale files (a test enforces parity).
