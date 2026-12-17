# Agent workflow: spec, checkpoint reviewers and a light guard

Status: approved
Branch: chore/agent-workflow
Approved-by: Karthick, 2026-12-16 ("ok keep the flow liberal … i am ok with all questions you listed")

## Outcome
In a Claude Code session in this repo, `git push origin main`, any force push and `cat .env` are refused by the guard with a reason, while every other command runs as before; a finished change gets a checkpoint report from the reviewers of the folders it touched.

## Checks
1. `npm run test:hooks` passes (push to main, force push, `.env` reads, forbidden moves, reminders, the lead switch).
2. The guard, fed `git push origin main` and `cat .env` the way Claude Code calls it, answers `deny` with a reason.
3. One trivial change under `apps/web` runs the checkpoint and produces a real reviewer report.
4. Nothing in `.claude/` mentions the hotel billing app, GST, invoices, the intern or pnpm.
5. Typecheck, lint and unit tests still pass.

## Decisions
- Adapted from `~/Desktop/billingapp/.claude` (read only). Kept: five reviewer agents, feature-intake, checkpoint, the six vendored mattpocock skills (MIT), three engineering skills, rules, hooks.
- One checkpoint instead of mid and final; fast checks only (build and full suites stay in CI).
- The guard blocks four things and only reminds about the spec and checkpoint; strict mode is not built and needs the owner's go.
- `VMS_LEAD=1` in the lead's git-ignored local settings lets him push `main` after a pull request; force pushes stay refused.
- The API reviewer checks queries against declared indexes (no `explain()` runs); the database and API review methods live inside the two agent files.
- Reviewer agents run on `claude-sonnet-5-5`.

## Checkpoints
Checkpoint: PASS 99b312a 2026-12-17 frontend-standards-reviewer (must fix: 0; judgement 1 fixed: autoCorrect="off"; browser check of the login toggle done) — checks: typecheck, lint, unit (components, lib/auth), test:hooks
