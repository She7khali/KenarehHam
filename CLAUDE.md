# Kenareham: instructions for Claude

Kenareham is a self-hosted, privacy-first, Discord-style chat app (servers, channels, DMs, voice/video via LiveKit), shipped as a Docker stack.

## Read this first (after any context compression)

1. [docs/STATUS.md](docs/STATUS.md): what exists right now, what is next, open questions. **Start here.**
2. [docs/README.md](docs/README.md): index of all memory docs and which question each one answers.
3. Then only the doc you need: [SECURITY](docs/SECURITY.md), [LOGGING](docs/LOGGING.md), [BACKUPS](docs/BACKUPS.md), [ADMIN-GUIDE](docs/ADMIN-GUIDE.md), [STRUCTURE](docs/STRUCTURE.md), [API](docs/API.md), [ARCHITECTURE](docs/ARCHITECTURE.md), [DECISIONS](docs/DECISIONS.md), [PLAN](docs/PLAN.md), [VERSIONING](docs/VERSIONING.md), [CHANGELOG](CHANGELOG.md).

## Maintenance protocol (mandatory)

After **every** change that adds, removes, moves or changes behavior of code, config or infra, before telling the user the work is done:

1. **CHANGELOG.md**: add an entry under `[Unreleased]` (type: Added/Changed/Fixed/Security/Removed, plus a weight tag, see VERSIONING.md).
2. **docs/STRUCTURE.md**: update if any file or folder was added, removed, renamed or its purpose changed.
3. **docs/STATUS.md**: update "Current state", "Next steps", "Known issues / unverified".
4. **docs/DECISIONS.md**: append an entry when a non-obvious choice was made (technology, security trade-off, rejected alternative).
5. **docs/ARCHITECTURE.md** and **docs/API.md**: update if services, data model, flows, security design or HTTP routes changed.
6. When a release is cut (user asks, or a milestone completes): follow docs/VERSIONING.md, run `node scripts/bump-version.mjs <patch|minor|major>`, move `[Unreleased]` into a dated version section.

Never record secrets, keys or passwords in any doc. Mark things not yet run or verified as "unverified" rather than implying they work.

## Project rules

- Security and privacy come first: no third-party CDNs/analytics, no plaintext message storage, admins cannot read message content.
- Package manager: pnpm via corepack (`corepack pnpm@9.15.4 ...`); Docker is not installed on the dev PC, so compose files must be marked unverified until tested on a Docker host.
- Commit only when the user asks. Commit messages end with the attribution line given by the harness.
