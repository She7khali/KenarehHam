# Status

Last updated: 2026-10-25 · Version: **1.5.2** (pnpm installed with npm, registry pre-check; 1.5.1: patient package downloads, npm mirror; 1.5.0: movie nights, smoother calls, faster chat, polls and pins) · All planned milestones are built. What remains is verification on real infrastructure and the post-1.0 backlog (see "Release checklist" and "Next steps").

## 1.5.2 summary: pnpm itself could not be fetched

The second update attempt on the VPS failed before any package: corepack's single request for pnpm got no answer in 5 minutes. pnpm is now installed with npm (retries, mirror) in a cached layer, and `update` checks the registry for 20 seconds before building. **Verified:** `bash -n`, shellcheck, the setup simulation (62) and the backup simulation (49, including 5 new checks: the warning when npm does not answer, the pointer to `npm-mirror`, building anyway without a terminal, and that a configured mirror is probed instead). **Not verified:** the Docker build; whether a given Iranian npm mirror serves every package of the lockfile.

## 1.5.1 summary: the update to 1.5.0 timed out downloading packages

On the owner's VPS (probably in Iran) the 1.5.0 build stopped with `ERR_SOCKET_TIMEOUT` from `registry.npmjs.org`; the running site was not affected. 1.5.1 makes the build patient (10-minute timeout, 5 retries, 4 downloads at a time), keeps downloaded packages in a BuildKit cache between attempts, and adds `./kenareham.sh npm-mirror <url>|off|status` (`NPM_REGISTRY` in `.env`, also used for pnpm itself through corepack). **Verified:** `bash -n`, shellcheck, the command against the fake-Docker setup (status, save, refusing an address with shell characters, off, usage). **Not verified:** the Docker build with the cache mount and the build arguments (no Docker here); the mirror with a real build.

## 1.5.0 summary: movie nights, calls, faster chat, polls and pins (decisions are ADR-088 to ADR-092)

The owner tested a real call on the VPS (it works) and asked for smoother calls, screen-share quality for watching films together, and then an update with a movie-night bundle, faster chat, call comforts and chat features. Built: a screen-share dialog (presets by purpose or resolution and frame rate, film sound without voice processing), full screen, theater view, separate volume for the film and for voices, an admin ceiling for share quality and a live bandwidth estimate; "Reconnecting…", a weak-connection mark, early loading of the call library, 540p on phones; ringtone, message sounds, missed calls, push to talk; instant channel switching and a fallback for networks that block WebSockets; pinned messages, anonymous polls, nicknames.

**Verified:** new tests (API 12: pins, polls, nicknames, the share ceiling and the bandwidth estimate; web 19: share options, limits, push to talk and volume settings, sounds, which channel is on screen, refresh and update of a feed); 17 mutation checks of the server rules (16 caught; the survivor was a redundant check, removed); a real-browser run on the production build with a scripted second person: a poll created in the dialog, voted on, a vote from the other person arriving live while my own choice stays marked, a message pinned from its menu and found through the pins list, a nickname shown in the member list and on messages, the sounds card, the admin ceiling reaching `/voice/config`, the activity figure, a channel shown within 150 ms after switching back while the server was slowed to 2 s, phone width.
**Not verified:** anything inside a real call (no LiveKit on this PC): the share dialog sending, theater view and tile volume with a real shared screen, push to talk, the ringtone and missed-call notice, reconnecting and the weak-connection mark; the WebSocket fallback on a network that really blocks WebSockets; the 0008 migration on the real PostgreSQL.

## 1.4.0 summary: private conversations (decisions are ADR-084 to ADR-087)

The owner asked for an end-to-end encryption option: recovery key for new devices, messages only, safety numbers. Built: Account, Security, End-to-end encryption (keys made in the browser, private key backed up locked with a recovery key or passphrase, unlock, remove from device, reset with the password); "Private, end to end" when starting a 1:1 or group conversation; a new conversation key whenever people join, leave or reset (newcomers cannot read earlier messages); encrypted sending, editing, retries and replies; safety numbers with a "verified" mark and a key-change warning; reports of private messages carry the reporter's text, marked as unverifiable. Private conversations have no files and no search. Signing out removes the key from the browser.

**Verified:** 32 new tests (API 15: only ciphertext in the database and no search tokens, every refusal, groups with join/leave rotation, a rotation race, reset, account deletion; shared 11 crypto tests; web 6 browser-logic tests, one of them for a bug the browser run found: messages opened at the same moment after a reload); 11 mutation checks of the server rules (all caught); a real-browser run on the production build with a second person scripted in Node using the same crypto code: setup, private conversation, the first key, both directions, edit, report (admin snapshot `supplied`), the other person resetting (warning, automatic new key, old messages closed for them), sign-out removes the key, wrong recovery key refused, right one typed in lower case with spaces works, phone width.
**Not verified:** two real browsers on two devices at once (the second person was a script), the new migration on the real PostgreSQL (PGlite in tests), Persian wording of the new screens in the browser (the texts exist and pass the key checks), a review by a cryptographer.

## 1.3.0 summary: reporting and statistics (decisions are ADR-081 to ADR-083)

The owner found no reporting on phones and asked for reports about people and servers, a "my reports" page, a better queue and statistics. Built: a "⋯" menu on every message (touch, long press, keyboard), reports about people and servers (administrators only), report reasons, My reports with withdraw, a filtered queue with each person's history and per-kind actions, an open-report badge on the account button, and Admin, Statistics with charts, a table and a CSV export. Full list in CHANGELOG [1.3.0].

**Verified:** 26 new tests (API 23, web 3; 490 in total, all green); 11 mutation checks of the rules (strangers cannot be reported, moderators never see person or server reports, actions must fit, my reports never show notes, only the reporter withdraws, the context server only when both are in it, withdrawn reports do not count, nobody reports their own server, statistics and peaks); a real-browser run with seeded people: keyboard menu and report dialog (category required, duplicate refused), report from a profile and from the server menu, My reports, the admin queue with filters and history, suspending a reported person (badge went from 4 to 3), the Statistics page and its charts' keyboard readout, phone width (button visible, long press opens the bottom sheet, no sideways scroll), Persian; axe-core clean on every new screen and dialog in both themes and Persian (and it found an older light-theme contrast problem, fixed).
**Full-app check after the release (2026-10-25):** the upgrade path of an existing 1.2.x database (a report from the old version becomes a message report, `stat_days` appears, the new uniqueness rule holds); the setup (62), backup (44) and logs (55) simulations; the production build in the browser with seeded people: sign-in through the form, every admin page, every account tab, a server channel, threads, search, direct messages and friends, sending a message, a reaction through the new menu; no API errors logged; axe-core clean on all of them in both themes after one fix (the sign-in pages had no `main` landmark: fixed, in [Unreleased]).
**Not verified:** a long press on a real phone (simulated with a touch pointer event), statistics over weeks of real use (snapshots and peaks begin on the install day), the new migration on the real PostgreSQL (PGlite in tests).

## 1.2.2 summary: the first real VPS install

The first install on the owner's VPS (public mode, `kenareham.3moho.ir`, Ubuntu, as root) came up healthy except for Caddy, which crashed in a loop on an empty `tls` directive in the Caddyfile (the first time the Caddyfile ran in public mode). Fixed in 1.2.2 (CHANGELOG). **Verified:** the simulation (62 checks) and the text Caddy sees in both modes; the real Caddy image was **not** run here (no Docker on the dev PC): the owner validates on the VPS with the command in INSTALL.md before restarting. Everything else in `doctor` was green on the real server: Postgres, Redis, API, LiveKit, firewall rules, log files, first backup.

## 1.2.1 summary: a safer first installation

A review of the setup scripts for the first real VPS install (CHANGELOG [1.2.1]): network pre-check, explained build failures, fail2ban and package-list fixes, DNS check first, log folder owner, smaller Docker build context, HTTP/3 port, voice address override. **Verified:** the setup simulation (51 checks, including a blocked Docker Hub, an unreachable npm registry, five kinds of build failure, the voice address override), shellcheck, `bash -n`, every relative link, anchor and file path in the docs (no broken ones). **Not verified (needs a real server):** the new network checks and fail2ban changes on a real Ubuntu/Debian host; that a registry mirror really helps on a blocked network (the message describes the documented Docker setting, it was not tried); the STUN override against a real LiveKit.

## 1.2.0 summary: logs and bug reports (decisions are ADR-075 to ADR-078; guide: [LOGGING.md](LOGGING.md))

One log file per kind of event in `deploy/logs`, a reference on every request that people see on errors, `./kenareham.sh report` (one redacted block to paste) and `./kenareham.sh log`, browsers reporting their own problems, and Account, Help (diagnostics to copy, microphone and camera check) with a crash screen. Full list in CHANGELOG [1.2.0].

**Verified:** 52 new tests (API 39, web 13) (the logger: format, redaction, rotation, failure of the folder; the app: request references, 500 handling, what is never written, auth/security/admin/voice/realtime/push/files lines, the client-log endpoint and its limits; the browser side: memory of events, reports, throttling, handlers, the copied text); 20 mutation checks of the logging rules (all caught); a bash simulation in which the **real built API** writes real files and `kenareham.sh log`, `report` and `doctor` read them through a fake Docker (55 checks, including redaction of IPs, e-mail, long keys and the setup token); the existing backup simulation still passes (44 checks); real-browser run of the Help tab (the microphone check really reached the `client` log with `mic_permission=denied`), the crash screen (its reference matched the log) and the global error handlers; axe-core clean on the Help tab in both themes and Persian; phone layout.
**Not verified (needs the real server):** the log folder ownership with the real Docker bind mount (the scripts create it as user 1000; a failure falls back to the container log and `doctor` says so), file rotation under real traffic, the `SIGTERM` shutdown line (the simulation ran on Windows, where the process is killed without a signal), and `report` on a real Ubuntu host (it was run on Git Bash with a fake Docker).

## 1.1.0 summary: the owner panel (decisions are ADR-071 to ADR-074)

Storage and capacity, live activity, a Security page, handing over the platform and servers, the Site page (name, welcome text, logo, announcement), moderators handling their server's reports, bulk actions and the backup list. Full list in CHANGELOG [1.1.0].

**Verified:** 27 new API tests (access control, counts, caching, online and voice figures, failed sign-in totals, both hand-overs with their rules, brand and logo re-encoding and refusals, announcement expiry and live delivery, moderator scoping, conflict of interest, bulk actions); the authorization rules (server hand-over, owner hand-over password, moderator permission and server scoping) were mutation-tested; real-browser runs of every new page and dialog (logo upload, announcement banner, branded sign-in page, bulk selection, admin and owner transfers, moderator report queue); axe-core clean on 12 pages and the dialogs in both themes and Persian.
**Not verified:** the same pages on a real server with real volumes (disk and database figures on Docker volumes), and with many people (the 30 s cache is the only protection of the capacity queries).

## M7 summary: backups, hardening, release (decisions are ADR-065 to ADR-070)

Encrypted backups and restore (database + uploads, authenticated streaming format keyed from the master key, read-back verification, retention, optional rsync copy, daily systemd timer, `backup-verify --deep` rehearsal, restore with a safety backup, restore on a new server with `--master-key-file`), backup health in the admin Overview and in `doctor`, a safer `update`, self-service account deletion, re-authentication rate limits, hop-limited proxy trust, isolation headers, container process limits, a load-test tool, a CI workflow with Trivy and Dependabot, and the documentation set (README, SECURITY, BACKUPS, ADMIN-GUIDE). Full list in CHANGELOG [1.0.0].

**Verified:** the backup file format (9 tests: every size around the chunk boundary, tampering anywhere, truncation including a forged "last chunk" flag, wrong key, key rotation; the truncation and length-authentication checks were mutation-tested), the backup/restore/update scripts against a simulated Docker host that runs the real built encryption tool (43 checks: encryption, damage and forged-checksum detection, wrong key, failed or empty dumps, retention, restore order, refusing newer or damaged backups, deep verify, update), the admin backup card (API test + real browser, light and dark, axe-clean), account deletion (10 API tests; the owner/server-owner/password/message-purge/username rules were mutation-tested; real browser run of the dialog), proxy trust (mutation-tested), the load tool end to end against the dev server (20 people, delivery p95 34 ms, accounts, messages and servers cleaned up), `pnpm audit --prod` clean.
**Not verified (needs a real server or runner):** a real `pg_dump`/restore cycle (the simulation fakes Postgres), the systemd timer, rsync copy, the Caddyfile changes (never run through Caddy), the CI workflow and the Trivy scan, a load test at the target size on the VPS, any independent security test.

## M6 summary: client polish (decisions are ADR-061 to ADR-064)

Installable app (manifest, icons, a small service worker that never stores API data), push notifications with empty messages (direct messages, mentions, calls, friend requests; per-kind switches, owner switch, throttled, skipped while the app is visible, bound to the login session, endpoint allow-list), code splitting (main bundle 631 to 439 kB), and an accessibility pass checked with axe-core (zero violations on every screen in both themes and both languages, plus dialogs). Full list in CHANGELOG [0.7.0], which also holds the setup hardening (ADR-059, ADR-060).

**Verified:** 20 API push tests (privacy of the payload, allow-list, session binding, throttle, preferences, visible-tab skip, cleanup; allow-list, session and visibility checks mutation-tested), 9 service worker tests (what it may cache, notification handling, same-site links only), real-browser run (service worker registers and activates from the production build, manifest served, Notifications tab incl. the "blocked" state, Persian, dialogs keep focus and give it back, axe-core). **Not verified (needs a real device and a real server):** an actual push arriving on a phone or desktop (the browser pane blocks notification permission and has no push service), install prompts, the Caddy cache headers (not run through Caddy), Safari/iOS behavior.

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
| CI (lint, test, audit, Trivy) | Written (`.github/workflows/ci.yml`, Dependabot). **Not yet run on a real runner.** |
| Test totals (1.5.0) | API 446, web 77, shared 24 = **547**; `-r lint`, `-r test` clean. |
| M4 direct messages (API + web) | Done. **Verified:** 35 new API tests (privacy, blocking, groups, reports, retention, live events; the stranger-access and block checks were mutation-tested), 6 web tests, and a browser run with scripted users: start from a member profile, live messages and rail badge, group creation, owner controls, block/unblock with retry, report -> admin queue (labelled "Direct message"), Persian RTL, phone layout. |
| M3 rich chat (API): replies, threads, reactions, mentions, uploads, ClamAV client, search, reports, retention jobs | Done. **Verified:** 208 API tests (PGlite, fake clamd, real WebSocket clients). `apps/worker` is not needed yet: jobs run inside the API (ADR-046). |
| M3 rich chat (web) | Done. **Verified:** 27 web tests, type-check, production build (174 kB gzip), manual browser run with a second scripted user (rich text, reply quote, reactions, mention badges, threads, encrypted image upload + lightbox, search + jump, report + admin queue, Persian RTL). |
| Docker: uploads volume, optional `clamav` profile, `./kenareham.sh clamav on/off` | Written; script logic simulated with a fake docker. **Unverified in real Docker** (sharp on alpine, clamav image hardening, volume ownership). |
| M5 voice and video (API + web) | Done, see the M5 summary above for what was and was not verified. 27 new API tests with a fake LiveKit admin client and real token parsing (the Connect check and the "drop people who lost access" logic were mutation-tested). |
| M6 client polish: PWA, push, code splitting, accessibility | Done, see the M6 summary above for what was and was not verified. |
| M7 backups, account deletion, hardening, CI, load test, docs | Done, see the M7 summary above for what was and was not verified. |
| 1.2.0 logs, request references, `report`, Help tab | Done, see the 1.2.0 summary above. |
| 1.2.1 setup review | Done, see the 1.2.1 summary above. |
| 1.2.2 Caddy fix | Done, see the 1.2.2 summary above. |
| 1.3.0 reporting and statistics | Done, see the 1.3.0 summary above. |
| 1.4.0 private (end-to-end encrypted) conversations | Done, see the 1.4.0 summary above. |
| 1.5.0 movie nights, calls, faster chat, polls and pins | Done, see the 1.5.0 summary above. |

Manual browser run that passed (M2, embedded DB): setup -> create server through the UI -> send message -> second user (script: register with referral code, join by invite, WebSocket) -> live member list + presence -> live message, edit ("(edited)") and delete -> typing indicator -> create channel through the UI -> unread dot while viewing another channel, cleared on open -> role created and a channel made read-only for @everyone through the settings UI, then confirmed enforced by the API (403 for the member, read access kept) -> Persian RTL layout -> light theme -> phone layout with drawer. Bugs found this way and fixed: presence set caused an infinite render loop; mobile drawer left a strip over the chat.

Git: commits `025dd79` (M0), `4e3f3dc` (memory docs), `ab3b0b3` (M1), `a4fb8f5` (M2), `f7df7b6` (0.3.1). `77dc07a` (M3, 0.4.0), `da55cae` (docs audit), `5adddd8` (M4, 0.5.0), `ddfaf27` (friend step, 0.5.1), `0a3de4b` (M5, 0.6.0). `2be016f` and `6fd364a` are the first real-server fixes.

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
| E2EE | DMs and group DMs only, chosen at creation, fixed per conversation; none for channels; after v1 | done (1.4.0, ADR-084 to ADR-087): recovery key, messages only, safety numbers |
| Antivirus | Optional ClamAV; owner sets platform default, per-server override, per-user force | done (M3, ADR-044); service unverified in Docker |

## Release checklist (before relying on 1.0.0 for important data)

1. **Real-server backup drill** on a test server: `./kenareham.sh backup`, `backup-verify latest --deep`, then one real `restore`; then the "new server" procedure in docs/BACKUPS.md. Save the master key off the server.
2. **Update the VM** (`./kenareham.sh update`, `backup-schedule on`) and check `doctor`; watch that Caddy starts with the new header lines (`./kenareham.sh logs caddy`).
3. **Real devices:** a call between two people works (owner, 2026-10-25); still to check: screen share, a call over mobile data, a push notification on a phone, installing the app.
4. **Push the repository** to its host and make the CI workflow pass once (fix whatever the first run finds).
5. **Load test** on the VPS size (`scripts/loadtest.mjs`, docs/ADMIN-GUIDE.md).
6. Optional but recommended: an independent security test (OWASP ZAP baseline, a reviewer who is not the author).

## Next steps after 1.0 (backlog, in rough order)

- Private conversations, later steps: files (an end-to-end attachment format with thumbnails made in the browser), search inside the browser, per-device keys, end-to-end encrypted calls (LiveKit E2EE).
- More than one API process (Socket.IO Redis adapter, ADR-035).
- Per-conversation retention; a per-user server limit decision; moderators suspending accounts (today only platform administrators can).
- Arrow-key navigation in tab lists and the emoji grid; a real screen-reader pass.
- Digest-pinned images (Dependabot can maintain them).

## Known issues / unverified

- 1.5.0: polls are anonymous in the app, but the database records who chose what (needed to change or take back a vote; deleted with the account). The screen-share ceiling is enforced by the app, so a modified app could ignore it. Volume sliders may be ignored by phones and iPads (they use the device volume). Sounds play only while the app is open and after the person has clicked or typed on the page once (browser rule). The channel memory is per tab and holds 30 channels of 100 messages.

- Screen sharing (ADR-089): quality is chosen by the person sharing; each viewer downloads the full bitrate (about 5 Mbit/s per viewer at 1080p/30, up to 12), with no platform-wide cap yet; watch the VPS's outgoing bandwidth on a movie night. Sound can only be shared from a tab or the whole screen (macOS: tabs only); phones cannot share. Viewers cannot set the film's volume apart from people's voices yet. The new options are type-checked and unit-tested; **not yet run in a real call**.

- Private (end-to-end) conversations: text only (no files, no search, @mentions are plain text); no forward secrecy inside a key generation; one key per person, not per device; signing out removes the key from the browser, so the recovery key is needed after every sign-in; a lost recovery key means a reset and losing access to earlier private messages; a 1:1 private conversation with someone who deleted their account cannot get a new key any more (the app says so); safety-number "verified" marks and the last seen keys live in the browser's storage (a new device starts over); a private window without IndexedDB keeps the key until the page is reloaded. The server sees who talks to whom and when. Not reviewed by a cryptographer.

- Reports: person and server reports go to platform administrators only; a server owner who wants to deal with a troublemaker in their own server uses their own moderation (kick, ban) or a message report. Reporting a person needs a shared server, a shared conversation or a friendship. "My reports" tells whether action was taken, not which. Statistics: "online at once" is sampled every 10 minutes (a short spike between samples is missed); peaks and storage start on the day 1.3.0 was installed.

- Installation: Docker Hub refuses connections from some countries (sanctions); a server there needs a registry mirror or another region (the setup says so before installing). Public-mode voice depends on a STUN server unless `--node-ip` is given (INSTALL.md). A domain under `.ir` works with Let's Encrypt, but that is untested here.

- Logs: Caddy, Postgres, Redis and LiveKit keep their own container logs (`./kenareham.sh logs <service>`), not files in `deploy/logs`; `report` includes the tail of each. The `http` log holds visitors' addresses (documented in SECURITY.md); a very busy server rotates it quickly (10 MB x 5), raise `LOG_MAX_MB` if you want a longer history. Browser reports are limited to 10 per page load, so a page stuck in an error loop is only partly visible (the first ones are).

- Owner panel: capacity figures are cached for 30 seconds and computed with aggregate SQL (fine for hundreds of people, check the query time on a very large database). The installed-app name and icon stay "Kenareham" whatever the owner chooses (static manifest). Moderators can see reported messages of their own server (ADR-074): tell your moderators. The announcement is an overlay at the top of the window; people can close it.

- Backups: the encryption and the scripts are tested, a real Postgres dump/restore cycle is not (see the release checklist). The backup status file is written by the script as root and read by the API container; on a host where `deploy/status` is not readable by the container user the admin card says "no backup recorded". In LAN mode a restored server has a new certificate authority (devices must trust it again). Caddy certificates, `.env` and `deploy/secrets` are not part of a backup.
- The Caddyfile now sets cache headers and `Cross-Origin-Opener-Policy` / `Cross-Origin-Resource-Policy` (never run through Caddy); `docker-compose.yml` gives every container `pids_limit: 512`.
- CI and Dependabot configuration have not run on a real runner.

- Push: no real delivery has been seen yet (see the M6 summary). A browser that rotates its subscription on its own is only repaired when the app is next opened; push to a device stops when its login session ends (sign in again, the app renews it). iOS needs the app added to the Home Screen. The API container now has outbound internet (edge network) for push.
- PWA: no offline reading (the service worker keeps only the shell and hashed files, by design). The Caddy cache-header block was written without a Caddy binary to validate it: if Caddy refuses to start after the update, `./kenareham.sh logs caddy` shows the line.
- Accessibility: tab lists and the emoji grid have no arrow-key navigation; no real screen-reader pass yet (ADR-064).

- First real-server run (Ubuntu VM in VMware, NAT, LAN mode): installed and running after eight fixes (package lock, placeholder address, Redis volume permission, own-stack port check, hidden DB error, DB password option, secrets/volume mismatch guard, HTTPS on an IP address). Every one of them is now prevented or detected by the setup (ADR-059, CHANGELOG [Unreleased]). **Still unverified:** the hardened setup itself on a real server (it was simulated with a fake Docker, 23 checks), the TURN relay range, real audio/video between two people, and the mute button the owner reported as not working (suspected browser microphone permission; the app now says why).
- Voice: **the owner tested a real call on the VPS (2026-10-25): it works.** Not reported in detail: which of camera, screen share and conversation calls were tried, and from which networks (mobile data in particular). If a join hangs for 25 seconds the UDP ports (50000-50100, 3478, TCP 7881) are blocked, the app says so. Call smoothness changes after 1.4.0 (reconnecting status, weak-connection mark, early loading, 540p on phones) are type-checked and unit-tested only; they need one real call to confirm.
- Voice: no push-to-talk, no ringtone for incoming calls (a dialog only), no call history or missed-call notice, no TURN over TLS (UDP 3478 and TCP 7881 only), no end-to-end encrypted media (LiveKit E2EE is a later option), one voice session per person, a call ends for you if the browser tab closes (heartbeat expires after 45 s). Presence lists refresh on events plus a 20 s poll.
- LiveKit uses `network_mode: host`; port 7880 binds all interfaces. On hosts set up with `setup-server.sh` ufw only lets Docker's private ranges reach it; elsewhere block 7880 yourself. Not used by the app until M5.
- Docker image tags are pinned by tag, not by digest. `use_external_ip`/`node_ip` for LAN mode untested.
- `Keyring.blindIndex` derives from the *current* master key: rotating the key requires re-indexing search tokens (ADR-006). Config loads one master key (id 0) only.
- Single API instance only: Socket.IO has no Redis adapter (ADR-035). Add `@socket.io/redis-adapter` before running more than one API process.
- The overwrite UI manages role overwrites only (the API also supports per-member overwrites). Channels inherit category overwrites (ADR-039).
- No ownership transfer for servers; no nicknames UI (`server_members.nickname` exists); owners cannot leave (must delete).
- Direct messages: starting a conversation needs a friendship (platform switch `dmRequiresFriends`, default on); a request needs a shared server. Existing conversations survive an unfriend, and a person who leaves every shared server can still be messaged in an existing conversation. Disabled accounts cannot be messaged. A group can have 10 people at most; only its creator manages it (ownership passes to the longest-standing member when they leave).
- Presence is per server, so the DM view shows no online dots yet.
- Retention for DMs is only the platform maximum (there is no per-conversation setting).
- DM unread badges refresh live (`dm.activity`) and every 60 s / on focus as a safety net.
- Rail unread dot for servers you are not viewing refreshes every 60 s and on window focus; mention counts are live (`mention` event).
- Edits to a thread's parent message are not live in an open thread panel.
- Search is whole-word only (blind index, ADR-006); attachment names are not searchable.
- Messages: 4000 chars, 10 per 10 s per user; reactions max 20 distinct emoji per message.
- Optional ClamAV: scan-required uploads are refused (503) while the scanner is down.
- Account deletion exists (ADR-067); the platform owner must hand the platform over first (ADR-072) and a server owner must hand each server over or delete it; `must_change_password` is not enforced; failed-login attempts are not audited by design.
- Web bundle: main chunk 439 kB (133 kB gzip), admin/account/settings/Persian/LiveKit load on demand.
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
