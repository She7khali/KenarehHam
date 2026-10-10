# Repository structure

Only files that exist today are listed as present. Planned items are marked *(planned)*. Update this file whenever a file or folder is added, removed, moved or repurposed.

```
.
├── CLAUDE.md                  Rules + maintenance protocol for Claude (auto-read)
├── CHANGELOG.md               Per-version change log with weight tags
├── package.json               Root: workspace scripts, version source of truth (0.1.0)
├── pnpm-workspace.yaml        Workspaces: apps/*, packages/*
├── pnpm-lock.yaml             Lockfile
├── tsconfig.base.json         Shared strict TS config
├── .gitignore                 Ignores node_modules, .env, deploy/secrets/*, livekit.yaml
├── .gitattributes             Forces LF for .sh/.yml/.yaml/Caddyfile
├── .env.example               Template for .env (mode, domain, TLS)
├── docker-compose.yml         Prod stack: caddy, postgres, redis, livekit (UNVERIFIED)
├── install.sh                 Installer: picks public/lan mode, generates secrets/.env/livekit.yaml (UNVERIFIED)
├── scripts/
│   └── bump-version.mjs       Syncs the version across all package.json files (--dry to preview)
├── deploy/
│   ├── caddy/Caddyfile        Reverse proxy, security headers, CSP, TLS modes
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
│   ├── api/                   Backend (currently only the crypto module)
│   │   └── src/
│   │       ├── crypto.ts            Keyring: AES-256-GCM seal/open, HKDF, rotation, blind index
│   │       └── crypto.test.ts       9 tests
│   ├── web/                   (planned) React + Vite PWA
│   └── worker/                (planned) BullMQ jobs: push, thumbnails, cleanup, backups
└── docs/
    ├── README.md              Index of memory docs
    ├── STATUS.md              Current state and next steps
    ├── STRUCTURE.md           This file
    ├── ARCHITECTURE.md        Services, flows, security design, data model
    ├── DECISIONS.md           Decision log (ADR-style)
    ├── VERSIONING.md          Version scheme by update weight
    └── PLAN.md                Copy of the owner-approved master plan
```

## Where to find things

| Looking for | Go to |
|---|---|
| Permission logic | `packages/shared/src/permissions.ts` |
| Encryption / blind index | `apps/api/src/crypto.ts` |
| Search word normalization | `packages/shared/src/search-normalize.ts` |
| TLS modes / security headers | `deploy/caddy/Caddyfile` |
| Secret generation | `install.sh` |
| Container hardening | `docker-compose.yml` (`x-hardened` anchor) |
| Version bump | `scripts/bump-version.mjs` |

## Naming conventions

- Workspace packages are `@kenareham/<name>`.
- Tests sit next to source as `*.test.ts` (Vitest).
- Secrets live only in `deploy/secrets/` and are mounted as Docker secrets.
