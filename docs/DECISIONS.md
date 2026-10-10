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
