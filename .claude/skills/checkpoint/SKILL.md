---
name: checkpoint
description: The review of a feature branch before Claude says the work is done and before a push. Runs the fast checks, sends the diff only to the reviewers whose folders changed, gets must-fix items fixed, and records "Checkpoint: PASS <sha>" in the branch spec. Use when the work is finished, when the guard reminds that the checkpoint does not cover HEAD, or when the user asks for a review. It is the only time the review agents run.
---

# Checkpoint

The reviewers are the expensive part, so they run here and nowhere else: once when the work is finished, and again before a push only if commits came after the last checkpoint. Run only the reviewers whose folders changed.

## 1. What changed
- Branch: `git branch --show-current`. Spec: `docs/specs/<branch with / replaced by ->.md` (no spec? run `feature-intake` short form first; it takes a minute).
- Commit the work first, so the review describes a commit.
- Range: from the last `Checkpoint: PASS <sha>` in the spec to `HEAD` (`<sha>..HEAD`); with no checkpoint yet, from where the branch left the branch its pull request targets (`origin/main...HEAD` normally; if it was cut from another unmerged branch, that branch instead, e.g. `feat/x...HEAD`).
- Files: `git diff --name-only <range>`. Nothing under `apps/` or `packages/`? Record the line (step 5) and stop: no agent runs.

## 2. Fast checks (minutes, not hours)
Run these and fix what fails before any reviewer starts:
- `npm run typecheck` and `npm run lint` from the repo root (turbo caches unchanged packages).
- Unit tests of what changed: in `apps/web`, `npx vitest run --project unit <changed folders>`; in a changed package, `npx vitest run` inside it.
- Integration tests only when `apps/web/src/server` changed, and only the files that cover the changed module: `npx vitest run --project integration test/integration/<file>.test.ts` in `apps/web`.

Do **not** run `npm run build`, the whole integration suite, `api-smoke.ts` or Playwright here: CI runs the build and both suites on the pull request. Say in the report which checks ran.

## 3. Reviewers for the changed folders only
| Changed files | Reviewer (Agent tool `subagent_type`) |
|---|---|
| `apps/web/src/app/**` (outside `app/api`), `components/**`, `lib/**`, `styles/**` | `frontend-standards-reviewer` |
| `apps/web/src/server/**`, `apps/web/src/app/api/**`, `packages/contracts/**`, `packages/domain/**`, `packages/permissions/**` | `backend-standards-reviewer` |
| any `collections.ts`, `server/core/mongo.ts`, `scripts/migrate.ts`, `scripts/seed.ts`, or a hunk with `aggregate(` / `createIndex` / `updateMany(` / `deleteMany(` | `database-reviewer` |
| a hunk in `apps/web/src/server/**` adding or changing `find(`, `findOne(`, `aggregate(`, `countDocuments(` or `distinct(` | `api-complexity-reviewer` |
| full-form spec only, any code | spec check: one `general-purpose` agent with the "Spec sub-agent" brief from step 4 of `.claude/skills/two-axis-review/SKILL.md`, range `origin/main...HEAD` |

Give each reviewer only the spec path, the range and its own file list; it reads the diff and checklist itself. Start the chosen reviewers in one message so they run in parallel. A short-form spec skips the spec check: its few checks are verified by you in step 2.

## 4. Fix, then re-check only what failed
- Fix every **must fix**. Each **judgement** item is fixed or answered in one line in the spec entry.
- Re-run only a reviewer that reported must-fix items, only on the new commits. Never re-run the whole set.
- **For the owner** items (live database steps, permissions, money rules) are listed for the user, not fixed by guessing.

## 5. Record and report
- Under `## Checkpoints` in the spec add: `Checkpoint: PASS <short sha of HEAD> <date> <reviewers run> <n must-fix fixed>`, then commit the spec alone (`docs(spec): checkpoint`). The guard treats a push as covered when only `docs/specs/` changed after that sha.
- Tell the user in plain words: checks run, reviewers run and why, what they found, what you fixed, what waits for the owner.
