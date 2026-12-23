# Security scan fix: es-toolkit 1.52.0 → 1.54.0

## Why
The CI step "Dependency and secret scanning" runs `npm audit --omit=dev --audit-level=high`.
On 22–23 Dec 2026 a new high advisory for `es-toolkit` (>=1.26.0 <1.53.1) was published, so every open PR (#32, #34–#38) started failing this step. Main last passed before the advisory.

## What changed
- `package-lock.json` only: `node_modules/es-toolkit` 1.52.0 → 1.54.0 (pulled in by `recharts`, a minor version within its `^1` range).
- No `package.json` change, no new package.
- The rest of the `npm audit fix` output was dropped on purpose: the local npm rewrote unrelated lockfile fields (removed Linux `libc` markers, added `peer` flags), which could change installs on CI.

## Checked
- `npm audit --omit=dev --audit-level=high --package-lock-only` → exit 0 (4 moderate left: semver in bullmq, uuid in exceljs; below the CI level, and the uuid fix needs a breaking `--force`).
- CI on this PR runs install, lint, type-check, unit tests and build.

## For the lead
- The 4 moderate advisories are left. Fixing uuid needs a breaking exceljs bump; decide later.
- After this merges, re-run the scan on the other open PRs.
