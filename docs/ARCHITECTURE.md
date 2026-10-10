# Architecture

Target design (from the approved plan). Items marked **[built]** exist in code today, **[unverified]** are written but never run, everything else is planned.

## Services

```
Internet / LAN
     |
  Caddy :80/:443  [unverified]  TLS: Let's Encrypt (public) | internal CA (lan)
     |-- /                -> static React build (web)               (planned)
     |-- /api, /socket.io -> api (NestJS+Fastify, Socket.IO)        (planned)
     '-- /rtc             -> livekit :7880 (host network)           [unverified]

 Docker network "internal" (internal: true, nothing published)
   postgres 16   data                                              [unverified]
   redis 7       sessions, pub/sub, rate limits, BullMQ            [unverified]
   api, worker   app logic, jobs                                   (planned)
   clamav        optional upload scanning                          (planned)
   backup        scheduled age-encrypted dumps                     (planned)
 LiveKit: network_mode host, media ports published (UDP 50000-50100, TCP 7881, TURN 3478)
```

Published ports: 80, 443 (Caddy), LiveKit media/TURN. Postgres, Redis, API are never published.

## Modes

`KENAREHAM_MODE=public` (domain + Let's Encrypt) or `lan` (Caddy `tls internal`, root CA exported to devices). Set by `install.sh`, stored in `.env`. HTTPS is mandatory in both (browsers need a secure context for camera/mic).

## Security design

| Layer | Design | State |
|---|---|---|
| Transport | HTTPS only, HSTS, CSP, frame deny, no CDN/third-party | Caddyfile [unverified] |
| Passwords | Argon2id | planned (M1) |
| Sessions | Opaque, stored in Redis, `HttpOnly; Secure; SameSite=Strict`, revocable, idle + absolute timeout | planned (M1) |
| 2FA | TOTP optional; recovery codes; passkeys v1.1 | planned |
| Message bodies | AES-256-GCM per message, AAD = row id, key from HKDF(master, purpose) | **[built]** `Keyring` |
| Key management | Master key(s) from Docker secret; key id byte allows rotation (`needsRotation`) | **[built]** (loading from secret planned) |
| Search | HMAC blind index per (channel, normalized word); exact word match only | **[built]** primitive; table planned (M3) |
| Attachments | Per-file key wrapped by master key; served only via API after permission check | planned (M3) |
| Authorization | One permission engine used by REST and WebSocket handlers | **[built]** `computePermissions` |
| Admin | Can manage accounts, **cannot read message content**; all actions in audit log | planned (M1) |
| Containers | non-root, `cap_drop ALL`, `no-new-privileges`, internal network, resource limits | partly in compose [unverified] |
| Push | Generic payloads only (push relay is a third party) | planned (M6) |

### Ciphertext wire format (`apps/api/src/crypto.ts`)

`base64url( version(1) | keyId(1) | nonce(12) | tag(16) | ciphertext )`. `version` is currently `1`. Changing this format is a Heavy change (see VERSIONING.md).

Purposes derived from the master key via HKDF-SHA256: `messages`, `search-index`, `key-wrap`.

### Permissions (`packages/shared/src/permissions.ts`)

Bigint bitfield (19 flags: ViewChannel ... Administrator). Evaluation order: owner -> base (@everyone | roles) -> Administrator bypass -> @everyone overwrite -> role overwrites (combined) -> member overwrite. If a channel context has no ViewChannel, the result is `0n`.

## Planned data model (Prisma/PostgreSQL)

`User`, `ReferralCode`, `ReferralUse`, `Server`, `ServerMember`, `Role`, `Channel` (text|voice|category), `PermissionOverwrite`, `ServerInvite`, `Message` (`content_enc`, `reply_to`, `thread_id`, `edited_at`, `deleted_at`), `SearchToken`, `Thread`, `Attachment`, `Reaction`, `Mention`, `DmChannel`, `DmParticipant`, `ReadState`, `PushSubscription`, `AuditLog`, `Setting`. Sessions live in Redis. IDs are time-sortable (ULID/snowflake).

Referral codes (join the platform, admin-made) are separate from server invites (join one server).

## Key flows (planned)

- **Register:** username + password + display name + referral code -> atomic code validation (not expired, uses left, not revoked) -> create user -> log `ReferralUse`.
- **First admin:** one-time setup token printed at first start (or CLI); no default password.
- **Send message:** WS event -> permission check -> normalize + tokenize -> seal body (AAD = message id) + blind-index tokens -> insert -> fan out over Redis pub/sub.
- **Voice/video:** client asks API -> permission check (`Connect`/`Speak`/`Video`) -> API mints short-lived LiveKit token -> client connects via `/rtc`. One voice channel = one LiveKit room; DM calls use ad-hoc rooms.
- **Password recovery (no email):** admin-issued single-use reset code, or user recovery codes.

## Capacity target

100-500 users, one VPS (guess: 4 vCPU / 8 GB / 80 GB SSD), voice/video groups about 10-25. To be confirmed by the owner.
