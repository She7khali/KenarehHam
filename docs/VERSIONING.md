# Versioning: by update weight

Scheme: **SemVer `MAJOR.MINOR.PATCH`**, chosen by the *weight* of the update. One version for the whole monorepo. The root `package.json` is the source of truth, and all workspace `package.json` files carry the same number (kept in sync by `scripts/bump-version.mjs`).

## Weight classes

| Weight | Bump | Meaning | Examples |
|---|---|---|---|
| **Light** | PATCH `0.1.0 -> 0.1.1` | No new capability and no compatibility risk | Bug fix, typo, doc-only change, test added, refactor with identical behavior, dependency patch bump, config tweak |
| **Medium** | MINOR `0.1.1 -> 0.2.0` | New capability or milestone slice, backward compatible, migrations apply automatically | New endpoint/page/feature, new admin tool, new compose service, additive DB migration, i18n language added |
| **Heavy** | MAJOR `0.x -> 1.0.0` and later `1.x -> 2.0.0` | Breaking change or one that needs manual action by the server owner | Breaking API/WebSocket protocol, ciphertext wire-format change, destructive/manual DB migration, secret/key format change, auth model change, env variable rename, dropping an installer mode |

## Decision procedure (ask in order)

1. Does the server owner have to do something by hand (edit `.env`, run a migration script, re-issue keys, reinstall), or can old clients/data stop working? -> **Heavy (MAJOR)**.
2. Otherwise, does it add or remove something a user or admin can see or do? -> **Medium (MINOR)**.
3. Otherwise -> **Light (PATCH)**.

If a release mixes weights, the **heaviest** one wins.

## Pre-1.0 rules (history: 0.x ended with 1.0.0 on 2026-10-12; from now on the weight classes above apply as written)

- While `0.y.z`, a Heavy change bumps MINOR (`0.2.0 -> 0.3.0`) and is marked **BREAKING** in the changelog. Stability promises begin at `1.0.0`.
- `1.0.0` is cut at the end of Milestone 7 (hardening and release), after the security checklist passes.
- Milestone mapping: M0 `0.1.x`, M1 `0.2.x`, M2 `0.3.x`, M3 `0.4.x`, M4 `0.5.x`, M5 `0.6.x`, M6 `0.7.x`, M7 `1.0.0`. Work inside a milestone that ships a visible feature is a MINOR step within that band when sensible; do not exceed the next band's number early.

## Special cases

- **Security fix**: at least PATCH, tagged `Security` in the changelog. Any fix that requires key rotation or user action is Heavy.
- **Encryption wire format** (`apps/api/src/crypto.ts`, `VERSION` byte): changing it is always Heavy and needs a migration plan in DECISIONS.md first.
- **Docs-only** commits do not require a version bump. They are logged under `[Unreleased]` and ride along with the next release.

## How to release

1. Make sure `[Unreleased]` in `CHANGELOG.md` is complete, and each line has a weight tag.
2. Pick the bump with the decision procedure above.
3. Run `node scripts/bump-version.mjs <patch|minor|major|X.Y.Z>` (add `--dry` to preview).
4. Move `[Unreleased]` entries under a new `## [X.Y.Z] - YYYY-MM-DD` heading with a one-line summary and the weight.
5. Update the version in `docs/STATUS.md`.
6. Commit (`Release vX.Y.Z`) and tag when the owner asks: `git tag vX.Y.Z`.

## Change log entry format

```
- [Light|Medium|Heavy] <type>: <what changed and why, in one line> (files: path, path)
```
Types: `Added`, `Changed`, `Fixed`, `Security`, `Removed`, `Docs`.
