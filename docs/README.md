# Kenareham documentation index

These files are the project's long-term memory. Each one answers one kind of question, so you can open only what you need.

| File | Answers the question | Update when |
|---|---|---|
| [../CLAUDE.md](../CLAUDE.md) | What are the rules and the maintenance protocol? | Rules change |
| [STATUS.md](STATUS.md) | Where are we now? What is next? What is unverified? | After every work session |
| [STRUCTURE.md](STRUCTURE.md) | Which file/folder does what? | Any file added/moved/removed/repurposed |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How do the parts fit together? Security design? Data model? | Services, flows, data model or security design change |
| [../README.md](../README.md) | What is this, and how do I start? | The product or install story changes |
| [SECURITY.md](SECURITY.md) | What is protected, against whom, what are the limits, what must the owner do? | Security design or limits change |
| [LOGGING.md](LOGGING.md) | Where are the logs? What is in each? How do I report a problem? | Logging, `report` or the Help tab changes |
| [BACKUPS.md](BACKUPS.md) | How do backups, restore and moving servers work? | Backup or restore behavior changes |
| [ADMIN-GUIDE.md](ADMIN-GUIDE.md) | How do I run a server day to day? | Admin features change |
| [INSTALL.md](INSTALL.md) | How do I put this on a server? What do the scripts do? | Scripts or install steps change |
| [API.md](API.md) | Which HTTP endpoints exist, who may call them, what are the limits? | Any route added/changed |
| [DECISIONS.md](DECISIONS.md) | Why was it built this way? What was rejected? | Any non-obvious decision |
| [PLAN.md](PLAN.md) | What is the approved master plan and milestone list? | Plan is renegotiated with the owner |
| [VERSIONING.md](VERSIONING.md) | How is the version number chosen? | The scheme changes |
| [../CHANGELOG.md](../CHANGELOG.md) | What changed, and in which version? | Every change |

## Quick lookup

- "What should I do next?" -> STATUS.md, "Next steps"
- "Where is the permission code?" -> STRUCTURE.md
- "Why blind-index search?" -> DECISIONS.md (ADR-006)
- "Why Drizzle / plain Fastify / no Tailwind?" -> DECISIONS.md (ADR-014 to ADR-016)
- "Which endpoint does X?" -> API.md
- "How do I install / update / troubleshoot the server?" -> INSTALL.md
- "Is my data safe? What can the admin see?" -> SECURITY.md
- "How do I back up / restore / move to a new server?" -> BACKUPS.md
- "Something broke: where do I look, what do I send?" -> LOGGING.md
- "How do I run the server?" -> ADMIN-GUIDE.md
- "What version are we, and why?" -> CHANGELOG.md + VERSIONING.md
- "What did the owner decide?" -> PLAN.md section 1, and DECISIONS.md

## Conventions

- Dates are `YYYY-MM-DD`. Versions follow VERSIONING.md.
- Mark anything not yet run on a real machine as **unverified**.
- Never write secrets into these files.
