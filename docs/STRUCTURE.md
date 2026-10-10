# Repository structure

Only files that exist today are listed as present. Planned items are marked *(planned)*. Update this file whenever a file or folder is added, removed, moved or repurposed.

```
.
├── CLAUDE.md                  Rules + maintenance protocol for Claude (auto-read)
├── CHANGELOG.md               Per-version change log with weight tags
├── package.json               Root: workspace scripts, version source of truth (0.2.0)
├── pnpm-workspace.yaml        Workspaces: apps/*, packages/*
├── pnpm-lock.yaml             Lockfile
├── tsconfig.base.json         Shared strict TS config
├── .gitignore / .gitattributes / .dockerignore
├── .env.example               Template for .env (mode, domain, TLS)
├── .claude/launch.json        Dev servers for the in-app browser: kenareham-api (:3000), kenareham-web (:5173)
├── docker-compose.yml         Prod stack: caddy(+web), api, postgres, redis, livekit (UNVERIFIED, no Docker on dev PC)
├── install.sh                 Installer: picks public/lan mode, generates secrets/.env/livekit.yaml (UNVERIFIED)
├── scripts/
│   └── bump-version.mjs       Syncs the version across all package.json files (--dry to preview)
├── deploy/
│   ├── caddy/Caddyfile        Reverse proxy, security headers, CSP, TLS modes, /api proxy, SPA fallback
│   ├── caddy/Dockerfile       Caddy image that also contains the built web app (/srv)
│   ├── livekit/               livekit.yaml is generated here by install.sh (git-ignored)
│   └── secrets/               Generated secrets (git-ignored; only .gitkeep tracked)
├── packages/
│   └── shared/                Code shared by api and web (pure TypeScript, no runtime deps)
│       └── src/
│           ├── permissions.ts       Permission bitfield, computePermissions (owner/admin/roles/overwrites)
│           ├── permissions.test.ts  10 tests: permissions + search normalization
│           ├── search-normalize.ts  normalizeForSearch, tokenize (Persian/Arabic folding)
│           └── index.ts             Re-exports
├── apps/
│   ├── api/                   Backend: Fastify 5 + zod + Drizzle
│   │   ├── package.json       scripts: dev (tsx watch), build (tsup), start, test, lint, db:generate
│   │   ├── Dockerfile         Multi-stage prod image (node:22-alpine, non-root, healthcheck) (UNVERIFIED)
│   │   ├── tsup.config.ts     Bundles to dist/main.js; bundles @kenareham/shared, keeps PGlite external
│   │   ├── drizzle.config.ts  drizzle-kit config
│   │   ├── vitest.config.ts   Test config (each file boots its own PGlite)
│   │   ├── drizzle/           Generated SQL migrations (0000_init.sql + meta/). Commit them.
│   │   └── src/
│   │       ├── main.ts              Entry: load config, start, print setup token, graceful shutdown
│   │       ├── bootstrap.ts         createRuntime(): db + kv + keyring + sessions + hasher -> AppContext
│   │       ├── config.ts            loadConfig, readSecret (NAME_FILE), refuses insecure production config
│   │       ├── context.ts           AppContext / ReqMeta types
│   │       ├── app.ts               buildApp(): hooks (flood limit, CSRF origin), error handler, route registration
│   │       ├── crypto.ts            Keyring: AES-256-GCM seal/open, HKDF, rotation, blind index (+ .test.ts)
│   │       ├── audit.ts             writeAudit (hash chain, advisory lock), verifyAuditChain, stableStringify
│   │       ├── kv.ts                KV interface + MemoryKV (dev/tests) + RedisKV (prod)
│   │       ├── db/schema.ts         Drizzle tables: users, referral_codes, referral_uses, password_resets, settings, audit_log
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
│   │       ├── services/admin.ts    overview, referral codes, users, audit, settings, role rules
│   │       ├── http/guards.ts       cookie helpers, requireAuth / requireAdmin
│   │       ├── http/routes-public.ts  /health, /public-config, /setup
│   │       ├── http/routes-auth.ts    /auth/* endpoints
│   │       ├── http/routes-admin.ts   /admin/* endpoints
│   │       └── test/                helpers.ts + register.test.ts, auth.test.ts, admin.test.ts (integration, PGlite)
│   ├── web/                   React 19 + Vite SPA
│   │   ├── index.html, vite.config.ts (dev proxy /api -> :3000), tsconfig.json
│   │   └── src/
│   │       ├── main.tsx / App.tsx   Bootstrap, providers, routes + guards (setup redirect, admin gate)
│   │       ├── api.ts               fetch wrapper, ApiError, DTO types
│   │       ├── auth.tsx             AuthProvider/useAuth (me + public-config queries, logout)
│   │       ├── i18n.ts, theme.ts    i18next (en/fa, RTL), dark/light
│   │       ├── i18n.test.ts         Locale key/placeholder parity tests
│   │       ├── styles.css           All styling (CSS variables, logical properties for RTL)
│   │       ├── locales/en.json, fa.json
│   │       ├── components/ui.tsx    TextField, Alert, Modal, CopyButton, error translation, fmtDate
│   │       ├── components/Prefs.tsx Language + theme switchers
│   │       └── pages/
│   │           ├── AuthPages.tsx    Login (+2FA), Register, Setup, ResetPassword
│   │           ├── Shell.tsx        Top bar layout + Home
│   │           ├── Account.tsx      Profile, password, 2FA (QR), sessions, appearance
│   │           └── admin/           AdminLayout, Overview, Referrals, Users, AuditAndSettings
│   └── worker/                (planned) BullMQ jobs: push, thumbnails, cleanup, backups
└── docs/
    ├── README.md              Index of memory docs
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
| Admin operations and role hierarchy | `apps/api/src/services/admin.ts` |
| Audit hash chain | `apps/api/src/audit.ts` |
| DB tables / migrations | `apps/api/src/db/schema.ts`, `apps/api/drizzle/` |
| Endpoint list | `docs/API.md` |
| UI strings (add both languages!) | `apps/web/src/locales/en.json`, `fa.json` |
| TLS modes / security headers | `deploy/caddy/Caddyfile` |
| Secret generation | `install.sh` |
| Container hardening | `docker-compose.yml` (`x-hardened` anchor) |
| Version bump | `scripts/bump-version.mjs` |

## Naming conventions

- Workspace packages are `@kenareham/<name>`.
- Tests sit next to source as `*.test.ts` (Vitest); API integration tests live in `apps/api/src/test/`.
- Secrets live only in `deploy/secrets/` and are mounted as Docker secrets.
- Schema change workflow: edit `db/schema.ts`, run `corepack pnpm@9.15.4 --filter @kenareham/api db:generate`, commit the new SQL in `apps/api/drizzle/`.
- Every new UI string goes in BOTH locale files (a test enforces parity).
