> **Note (2026-10-11):** implementation deviates from this plan in three places: Drizzle instead of Prisma, plain Fastify + zod instead of NestJS, hand-written CSS instead of Tailwind. See DECISIONS ADR-014 to ADR-016. The rest is unchanged.

# Kenareham: Master Plan

## 1. Context

Kenareham is a self-hosted, Discord-style chat platform. People join servers, talk in text channels, and use voice/video channels. The main requirement is that **user data stays private and unreachable by outsiders**. It must also be **easy to install on the owner's own server with Docker**.

Decisions confirmed with the owner:

| Topic | Decision |
|---|---|
| Privacy model | Strong server-side security (TLS, encryption at rest, hardened containers). No E2EE in v1. |
| TLS fallback | Server may have **no public domain or internet** (LAN, VPN, home server). A built-in internal-CA HTTPS mode is required. |
| Scale | Small private community, **about 100 to 500 users**, on **one VPS**. |
| Stack | TypeScript everywhere: React + NestJS (Fastify) + PostgreSQL + Redis. |
| Video | Self-hosted **LiveKit** (open-source SFU) in Docker. |
| Sign-up | Login and Register pages. **Registration requires an admin-created referral code.** A practical **admin dashboard** is needed. |
| V1 features | Servers, text channels, roles and permissions. Voice/video channels with screen share. DMs and group DMs with 1:1 calls. File/image uploads, reactions, replies, threads, mentions, search. |
| Basics | Multi-language UI including **Persian (RTL)**, mobile-friendly **PWA with push**, dark/light themes. |
| Not selected | Backups were not chosen. I include **encrypted backups as a default-on feature**, because losing data is also a data-safety failure. It is easy to remove. |

The working directory is empty (greenfield, not a git repo). Nothing needs to be reused.

---

## 2. Architecture

```
Internet / LAN
     |
  [Caddy]  :443 (TLS: Let's Encrypt in public mode, internal CA in LAN mode)
     |-- /            -> static React build
     |-- /api, /ws    -> api (NestJS + Fastify + Socket.IO)
     '-- /rtc         -> livekit (WebSocket signaling)

 Internal Docker network (nothing below is published to the host)
   api      <-> postgres (data) , redis (sessions, pub/sub, rate limits, queues)
   worker   (BullMQ jobs: push, thumbnails, cleanup, retention, backups)
   livekit  (SFU + built-in TURN)   <- only media ports (UDP/TCP) published
   clamav   (optional upload scanning)
   backup   (scheduled encrypted dumps)
```

Only these ports are exposed: 80 (redirect), 443, and the LiveKit media/TURN ports. Postgres, Redis and the API are never published.

### Tech choices

- **Monorepo:** pnpm workspaces. `apps/web`, `apps/api`, `apps/worker`, `packages/shared` (types, zod schemas, permission bitfield), `deploy/`.
- **Web:** React + Vite + TypeScript, TanStack Query, Zustand, Tailwind, i18next, `vite-plugin-pwa`. Fonts and assets are self-hosted. **No third-party CDNs, analytics, or trackers.**
- **API:** NestJS on the Fastify adapter. Prisma for the schema and migrations. zod validation at every boundary. Socket.IO for realtime, with the Redis adapter.
- **Auth:** opaque server-side sessions stored in Redis. They are easy to revoke and avoid JWT pitfalls. Cookies are `HttpOnly; Secure; SameSite=Strict`. Passwords use **Argon2id**. Optional **TOTP 2FA**, with passkeys (WebAuthn) as a v1.1 candidate.
- **Voice/video:** LiveKit. The API mints short-lived room tokens after a permission check. One voice channel maps to one LiveKit room. A DM call is an ad-hoc room.
- **Files:** stored on a Docker volume and served **only through the API** after a permission check. No public URLs. Each file is **encrypted at rest** with AES-256-GCM.

---

## 3. Security Design (top priority)

**Transport**
- HTTPS only, HSTS, no plaintext listener except the redirect. The app refuses to start in an insecure configuration.
- **Public mode:** Caddy gets Let's Encrypt certificates automatically.
- **LAN/no-domain mode:** `KENAREHAM_MODE=lan` uses Caddy `tls internal` (a local CA). An install helper exports the root CA certificate with step-by-step instructions to trust it on Windows, macOS, Android, iOS and Linux. HTTPS is mandatory anyway, because browsers block camera and mic without a secure context.
- LiveKit media is encrypted (DTLS-SRTP). The TURN server is configured for restricted-network users.

**Data at rest**
- Message bodies are **encrypted in the application** (AES-256-GCM, envelope encryption). A stolen DB dump or backup is unreadable without the master key.
- The master key comes from a **Docker secret**, not an env var, and key rotation is supported.
- Attachments are encrypted at rest with a per-file key wrapped by the master key.
- Search uses **blind indexes** (HMAC of normalized words) so encrypted content stays searchable. Persian normalization covers ي/ی, ك/ک, ZWNJ and diacritics.
  - Trade-off: exact-word search only, with no fuzzy or prefix matching. This is the cost of not storing searchable plaintext.
- Recommended host-level layer: full-disk encryption (LUKS) on the VPS, documented in the install guide.

**Application**
- Central **permission engine** (Discord-style bitfields, role plus per-channel overwrites), enforced server-side on every REST and WebSocket action. It has an exhaustive unit-test suite.
- Strict CSP, `X-Content-Type-Options`, frame denial, and a strict CORS allowlist. CSRF protection via SameSite plus an origin check. Rate limiting (Redis) on login, register, uploads and websocket events. Brute-force lockout with backoff. Strict upload validation (type sniffing, size limits, image re-encoding to strip EXIF).
- Sessions: device list, "log out everywhere", forced logout by admins, idle and absolute timeouts.
- **Admins can manage accounts but cannot read message content.** Admin actions are written to an immutable audit log.
- Logs contain no message content, tokens or passwords. Metadata is kept minimal, with configurable retention.
- Push notifications carry **generic payloads** ("New message"), because the browser vendor's push relay sees them.
- Optional LiveKit media E2EE is a roadmap item.

**Docker hardening**
- Non-root users, `read_only` filesystems, `cap_drop: ALL`, `no-new-privileges`, resource limits, healthchecks, pinned image digests, and an internal-only network for the data services.
- Secrets are generated at install time and never committed.
- Image scanning (Trivy) and `pnpm audit` in CI.

---

## 4. Referral-Code Registration and Admin Dashboard

**Register flow:** the user enters username, password, display name and a referral code. The code is validated atomically (not expired, uses left, not revoked), the account is created, and the code usage is logged. The first admin is created through a one-time setup token printed in the server logs, or via CLI. This avoids default passwords.

**Referral codes** (created by admins): max uses, expiry, a note ("for Ali's family"), an optional auto-assigned role, optional auto-join servers, and revoke/regenerate. Each code has a usage history (who registered with it).

**Password recovery without email:** admins issue a single-use reset code, and users get one-time recovery codes at 2FA setup. Email is not required, so no SMTP dependency or third-party mail provider handles user data. (Optional SMTP can be added later.)

**Admin dashboard** (role-gated, separate area of the web app):
1. **Overview:** active users, storage used, voice rooms live, service health (API, DB, Redis, LiveKit, disk).
2. **Referral codes:** create, bulk-create, copy link, revoke, usage stats.
3. **Users:** search, view devices and sessions, disable or ban, force logout, reset 2FA or password, change platform role, delete account (with data-retention rules).
4. **Servers:** list, member counts, storage, transfer ownership, suspend. Message content is not shown.
5. **Audit log:** filterable, exportable, tamper-evident.
6. **Settings:** upload limits, retention periods, registration on/off, default language, voice limits, branding.
7. **Backups:** status, last run, one-click "run now". Restore stays a CLI action.

---

## 5. Data Model (Prisma, PostgreSQL)

`User`, `Session(Redis)`, `ReferralCode`, `ReferralUse`, `Server`, `ServerMember`, `Role`, `Channel` (text | voice | category), `PermissionOverwrite`, `ServerInvite`, `Message` (`content_enc`, `reply_to`, `thread_id`, `edited_at`, `deleted_at`), `SearchToken` (blind index), `Thread`, `Attachment`, `Reaction`, `Mention`, `DmChannel` (1:1 or group), `DmParticipant`, `ReadState`, `PushSubscription`, `AuditLog`, `Setting`.

- IDs are time-sortable (ULID/snowflake) for cursor pagination.
- Server invites (join a server) are separate from referral codes (join the platform).

---

## 6. Deployment and "Easy Setup"

**Compose services:** `caddy`, `web` (static assets), `api`, `worker`, `postgres`, `redis`, `livekit`, `backup`, and optional `clamav`.

**Target install experience** on a fresh Linux VPS or home server:
```
git clone ... && cd kenareham
./install.sh        # asks: public domain or LAN mode, admin username
docker compose up -d
```
`install.sh` checks Docker, generates all secrets (DB password, master key, LiveKit keys, session secret), writes `.env` and the secrets directory, picks the TLS mode, prints the firewall ports to open, runs migrations, and prints the one-time admin setup link.

Also included:
- `kenareham` helper script: `update`, `backup`, `restore`, `rotate-keys`, `create-admin`, `export-ca`, `logs`, `doctor`.
- `docker-compose.dev.yml` for local development (Docker Desktop on Windows works).
- Published images (GHCR) plus build-from-source.
- **Backups:** nightly `pg_dump` plus attachments, encrypted with `age`, with retention and a tested restore script.
- Documentation: `INSTALL.md`, `SECURITY.md`, `ADMIN-GUIDE.md`, `LAN-MODE.md`, `BACKUP-RESTORE.md`.

**Server sizing guess:** 4 vCPU, 8 GB RAM, 80 GB SSD, 1 Gbps. This supports roughly 500 users, with video groups of about 10 to 25 per call. To be confirmed.

---

## 7. Milestones

| # | Milestone | Outcome |
|---|---|---|
| 0 | **Foundations** | Monorepo, lint/test/CI, dev compose, Caddy with TLS (both modes), security headers, health endpoints |
| 1 | **Auth and admin core** | Admin bootstrap, login/register with referral codes, sessions, 2FA, admin dashboard (referrals, users, audit) |
| 2 | **Servers and text chat** | Servers, channels, roles, permission engine, realtime messages, typing, presence, unread state |
| 3 | **Rich chat** | Replies, threads, reactions, mentions, encrypted uploads (with previews), blind-index search, edit/delete |
| 4 | **DMs** | 1:1 and group DMs, read states |
| 5 | **Voice/video** | LiveKit voice channels, camera, screen share, DM calls, mute/deafen UI, device picker, TURN verified |
| 6 | **Client polish** | i18n (English and Persian, RTL), themes, responsive layout, PWA install and push, accessibility |
| 7 | **Hardening and release** | Backups and restore drill, load test, security review and scans, docs, installer polish, v1.0 |

Each milestone ends in something runnable. M0 to M2 give a working private text-chat MVP.

---

## 8. Verification (end to end)

- **Unit:** permission engine (role and overwrite combinations), crypto helpers (encrypt/decrypt, key rotation), referral-code validation, Persian normalization for search.
- **Integration:** API against real Postgres and Redis in containers (Testcontainers). Includes auth flows, race conditions on referral-code use limits, and authorization on every endpoint (IDOR checks).
- **E2E (Playwright):** register with a code, create a server, chat between two browsers, reactions and threads, upload a file, search, DM, and a voice call with a fake media device. Run in both LTR and RTL.
- **Security:** OWASP ZAP baseline scan, Trivy image scan, `pnpm audit`, a check that Postgres and Redis ports are unreachable from outside, and a check that plain HTTP is never served.
- **Deploy test:** on a clean VM, run `./install.sh` and `docker compose up` in both **public** and **LAN** modes, then test a call across NAT with TURN.
- **Resilience:** a backup-to-restore drill onto a new machine, and a k6 websocket load test at 500 concurrent users.

---

## 9. Defaults I Am Assuming (tell me if any are wrong)

1. No email or SMTP in v1. Recovery uses admin-issued reset codes plus recovery codes.
2. Admins cannot read message content.
3. Default UI language: English, with Persian fully supported. Users can switch.
4. File size limit: 25 MB by default, configurable. Message retention: keep forever by default, configurable.
5. Antivirus scanning (ClamAV) is optional and off by default, because it needs about 1 GB RAM.
6. Server invites (links to join a server) exist in addition to referral codes (which allow platform registration).

## 10. Questions (ALL ANSWERED 2026-10-11, see DECISIONS ADR-024 to ADR-031)

1. Do you have a **domain name**, and will it be a public VPS or a LAN or VPN deployment, or both? The answer decides the default install mode.
2. What are the **VPS specs** (CPU, RAM, bandwidth)? This determines the realistic video-call size.
3. Is the **default language** English or Persian? Should the logo and branding be Persian-first?
4. Should **everyone be able to create servers**, or only admins and approved users?
5. Should a platform admin be able to **delete a user's messages** for abuse, or only suspend accounts?
6. Should **message history** have a retention limit (for example, auto-delete after N months)?
7. Do you want **E2EE for DMs** on the roadmap after v1?
8. Is **ClamAV** worth enabling if the VPS has enough RAM?
