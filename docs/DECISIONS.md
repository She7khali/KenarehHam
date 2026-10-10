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
