---
name: lead-review
description: The lead's own re-test of a pull request before it is merged into main. Pulls the branch, re-runs the checks and every reviewer that applies over the whole pull request (not only since the developer's last checkpoint), looks at the changed screens, and reports what blocks the merge. Use when Karthick says "review PR <n>", "re-test this branch" or "is this ready to merge". Only the lead runs it.
---

# Lead review

The developer's checkpoint reviewed the work in pieces. This review looks at the whole pull request once, with fresh reviewers, before it reaches `main` (which deploys to production).

## 1. Get the branch
- `gh pr view <n> --json title,headRefName,baseRefName,files` and `gh pr checks <n>`. A red CI job is the first finding.
- `gh pr checkout <n>` (or `git fetch origin && git switch <branch>`). Never on `main`.
- Read the spec `docs/specs/<branch with / replaced by ->.md`: the outcome, its checks, the checkpoint lines, and any `## Questions for the lead`. No spec is itself a finding.
- Range: `origin/<base>...HEAD`, the whole pull request.

## 2. Checks
Fast checks as in the `checkpoint` skill step 2, but over every changed folder of the whole range. Add the full integration suite (`npx vitest run --project integration` in `apps/web`) when `apps/web/src/server` or `packages/` changed: it takes a few minutes, and this is the last stop before production.

## 3. Reviewers
- Choose them with the table in `checkpoint` step 3, over the whole range. Give each the spec path, the range and its file list. Start them in one message.
- Add `edge-case-analyst` when the change touches money, trips, advances, imports, sync, permissions or a database write.
- Treat a reviewer's suggested fix as a suggestion: a must-fix about an index or a query is confirmed with `explain()` on the local database, not taken on trust.

## 4. Look at it
For each changed screen: run the app on the local `vms_dev` database (never the live `sms_vms`), sign in with agent-browser, and look at the screen at 1440 and 390 px, including its empty, error and low-privilege states. Close the browser afterwards.

## 5. Report to the lead
In plain words: what the pull request does, what blocks the merge (failing checks, must-fix items, unanswered spec questions, owner steps such as a live migration or a Vercel variable), and what can wait. Do not fix, commit, push, comment on GitHub or merge unless the lead asks; the developer fixes their own branch unless the lead says otherwise.

## Merging
The lead merges with "Create a merge commit". See "Deployment" in `CLAUDE.md` for which merges Vercel deploys.
