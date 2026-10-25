# Security

Kenareham is built so that **people's data stays out of the hands of outsiders**. This page says what is protected, how, against whom, and where the limits are. It is meant to be honest: where something is not protected, it says so.

## Who it protects against

| Threat | Protected? |
|---|---|
| Someone on the internet (scanning, guessing, injecting) | **Yes**: only HTTPS and the voice ports are reachable; strict authentication, rate limits, input validation. |
| A member of the platform reading other people's messages or files | **Yes**: every read goes through one permission check; things you may not see answer "not found". |
| A platform administrator browsing messages | **Yes, in the app**: the admin area has no way to read message content. The only exception is a message a member **reported**, which the admins review, and for a message in a server also that server's moderators (members are told so in the report dialog). Reporting a **person** or a **server** copies only names (and the server's size), never messages, and reaches platform administrators only. The Statistics page shows counts and sizes, never names of people or text. |
| Someone who steals the disk, a database dump or a backup | **Yes** for message text, files and backups (encrypted with the master key). **No** for metadata in the database: usernames, server and channel names, who is in which server, timestamps. |
| Someone who steals the whole server (disk **and** `deploy/secrets`) | **No.** They have the master key. Use full-disk encryption (LUKS) and keep the server physically and administratively safe. |
| The server operator (whoever has root on the machine) | **No** for server channels and standard conversations: the server decrypts them to serve them, so root can read them. **Yes** for private (end-to-end encrypted) conversations: the server only holds ciphertext and keys it cannot open. Root could still change the app that the server sends to browsers, which no web app can rule out; see below. |
| A malicious or compromised browser vendor push service | Sees only that a notification was sent and when (the payload is encrypted and says "New message"). |

## How each layer is protected

**Network.** HTTPS only (Let's Encrypt in public mode, an internal certificate authority in LAN mode), HSTS, a strict Content-Security-Policy (no third-party scripts, fonts, analytics or CDNs: everything is served from your server), frame denial, `nosniff`, no-referrer, cross-origin isolation headers. The host firewall allows only SSH, 80, 443 and the voice ports; the database, Redis and the API are on an internal Docker network and are never published. Behind Caddy the API believes exactly one proxy hop for the client address.

**Accounts.** Registration needs an administrator-made referral code (single use or limited, with expiry; the use is claimed atomically so two people cannot share the last use). Passwords: Argon2id (19 MiB, 2 passes); a minimum length, and no password that is one repeated character or contains the username (there is no list of breached passwords: a longer passphrase is the real protection). Sessions are opaque random tokens kept in Redis (only a hash of the secret is stored), in a cookie that is `HttpOnly`, `Secure`, `SameSite=Strict` and `__Host-` prefixed; they expire after 7 idle days or 30 days in total and can be revoked per device, everywhere, or by an administrator. Optional TOTP two-step sign-in with single-use recovery codes and code-replay protection. Sign-in, registration (guessing referral codes), password reset and re-entering a password (change password, two-step setup, account deletion) are all rate limited per account, per address and per pair. Wrong user and wrong password take the same time and give the same answer.

**Permissions.** Discord-style bit permissions with roles and per-channel overrides, enforced on the server for every HTTP route and every WebSocket event through one function (`channelAccess`). Losing a permission, being kicked, banned, suspended, blocked or removed ends live access immediately (open sockets and voice rooms are re-checked). Hidden or foreign channels, conversations and files return the same "not found" as ones that do not exist. Direct messages leak nothing about who exists or who blocked whom.

**Data at rest.** Every message body is sealed with AES-256-GCM (envelope encryption; keys derived from the master key; the ciphertext is bound to its row so rows cannot be swapped). Every uploaded file has its own random key, wrapped by the master key. Search uses keyed hashes of words (blind indexes), so the database holds no searchable plaintext (the trade-off: exact words only). TOTP secrets, push subscription endpoints and the push signing key are sealed too. Backups are encrypted (see [BACKUPS.md](BACKUPS.md)). The master key lives in a Docker secret file, never in the database or the images.

**Files.** The type is detected from the content (not the name); pictures are re-encoded (which removes location and camera data); everything else is served as a download with a sandbox policy and `nosniff`; size limits; optional ClamAV scanning (platform default, per server, per person).

**Logs.** The server writes its logs to files on your server only (`deploy/logs`, size-rotated), never to a third party. A log line never holds message text, search words, file or channel names, passwords, cookies or keys: requests are logged by route pattern (no query strings), secret-looking field names are replaced and long token-like strings are masked. A failed sign-in logs the account's id, or for an unknown name only a short tag of it (people type passwords into that box). Lines do hold visitors' IP addresses, account ids and browser identification, which an owner needs against abuse; they are readable by whoever has root on the server (as is everything else there) and leave the server only through `./kenareham.sh report`, which shortens addresses and hides tokens first. People's browsers can report errors to the `client` log (no sign-in needed, 30 per minute per address, at most 5 per request, short text only). Details: [LOGGING.md](LOGGING.md).

**Content.** Messages are rendered as text (there is no HTML injection path); links open with `noopener noreferrer nofollow`.

**Notifications.** Push messages contain only a fixed phrase ("New message"), no names or text; they are skipped while the app is open; endpoints are accepted only from Google, Mozilla, Apple and Windows push services (so the server cannot be steered at internal addresses); each subscription ends with the login that created it.

**Private conversations (end-to-end encrypted).** A person turns them on under Account, Security. Their browser makes an ECDH P-256 key pair; the private key never leaves the browser unencrypted (kept as a non-extractable key; a backup on the server is locked with their recovery key or passphrase through PBKDF2-SHA256, 600,000 rounds, and AES-256-GCM). Each conversation has a random AES-256-GCM key per generation, wrapped for each person; a new one is made whenever people join, leave or reset their keys, so newcomers cannot read earlier messages and people who left cannot read later ones. Messages are bound to their conversation, generation and sender. Safety numbers let two people check that the server handed out the right keys. What the server still sees: who is in the conversation, who wrote when, message sizes, reactions. Limits: no forward secrecy inside a key generation (someone who steals a person's private key or recovery key can open that person's earlier conversation keys); one key per person, not per device; the browser can only be as honest as the app the server sends it, so someone who controls the server could ship a changed app that leaks keys, as with any web app (compare safety numbers, and keep the server in trusted hands). Signing out removes the key from the browser. No files and no search in private conversations; a report of a private message carries the text the reporter's app shows, marked as unverifiable (ADR-084 to ADR-087).

**Polls, pins, nicknames (1.5.0).** Poll answers are sealed like message text; votes are shown only as counts (and to each person their own choice), but the database records who chose what so a vote can be changed, and removes it with the account. Polls are refused in private conversations. Nicknames are stored as plain metadata like display names.

**Voice and video.** Media is encrypted in transit (DTLS-SRTP) through your own LiveKit server. The server (SFU) can access the media; it is not end-to-end encrypted. Rooms are joined with short-lived signed tokens that follow the same permission checks.

**Logs.** Request logs never contain cookies, authorization headers, bodies, message text or tokens. The only secret ever printed is the one-time owner setup token at first start.

**Audit.** Administrator actions, sign-ins and security changes are written to a hash-chained audit log; `GET /admin/audit/verify` detects edits or deletions.

**Containers.** Non-root users, `no-new-privileges`, all Linux capabilities dropped (only what a service needs is added back), read-only root filesystem for the API, a process limit, an internal-only network for the data services, secrets as files, healthchecks.

**Your data, your choice.** Members can delete their account (their name and sign-in details are erased; their messages stay as "Deleted user" or are erased too, as they choose). Retention can be limited per server with a platform-wide maximum.

## What you must do

1. **Save `deploy/secrets/master_key` off the server** (password manager or a printed copy in a safe place). It cannot be recovered.
2. **Copy backups to another machine** ([BACKUPS.md](BACKUPS.md)).
3. **Use full-disk encryption** on the server if it is somewhere others can reach it.
4. **Keep it updated**: `./kenareham.sh update` (it backs up first). The setup turns on automatic security updates for the operating system.
5. **Open the same ports in your provider's firewall** and nothing more.
6. Give administrator rights to few people; the audit log shows what they did.

## Reporting a vulnerability

Tell the platform owner of the server you use. If you are the owner and find a flaw in Kenareham itself, fix or report it in the project where you keep the source.

## How this was checked, and what was not

- Automated tests (412) cover authentication, permissions (including mutation checks of the critical rules), encryption, uploads, direct-message privacy, blocking, push, account deletion and backups.
- `pnpm audit` reports no known vulnerabilities in the shipped dependencies at the time of release.
- Accessibility and the browser app were checked with axe-core and real browser runs.
- **Not done:** an independent penetration test; an OWASP ZAP scan of a running instance; running the Trivy image scan and the CI workflow on a real runner (they are written in `.github/` and need a first run); a security review by someone other than the author. Treat these as your homework before putting very sensitive data on the server.
- **End-to-end encryption** (1.4.0): 15 API tests (only ciphertext in the database, no search tokens, every refusal, groups, a rotation race, reset, account deletion), 11 crypto tests in the shared package, 6 browser-logic tests, 11 mutation checks of the server rules (all caught), and a real-browser run against a second person whose browser logic ran from a script. It has **not** been reviewed by a cryptographer.
- **Known limits:** metadata is not encrypted in the database; the server operator can read everything except private (end-to-end) conversations; server channels, standard conversations and voice are not end-to-end encrypted; one API process only; images are tagged, not pinned by digest (scan them in CI).
