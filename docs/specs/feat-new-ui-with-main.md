# Bring the Warm bento UI to main together with Ramprasanth's trip changes

Status: approved
Branch: feat/new-ui-with-main
Approved-by: Karthick, 2026-12-17 ("yes combine with Ram's changes and open a PR")

## Outcome
A pull request into `main` that, once merged, shows the new Warm bento screens everywhere while keeping every trip feature Ramprasanth pushed on 16 Dec 2026 (journey progress with place names, call driver, LR from the trips list, pace filter chips, advances panel and pay-at-unloading on the trip page, advances filtered by trip).

## Checks
1. No conflict markers remain; typecheck, lint, package and unit tests pass.
2. Integration tests covering trips, advances, board and dates pass (phase1, phase3-money, phase4-dates, phase7-queries).
3. On the local server, /trips (under way and upcoming), a trip page, /board and a vehicle page load at 1440 and 390 px with no page errors and no sideways scroll, and show the LR button, the Call button and the advances panel.
4. The checkpoint reviewers for the changed folders report no unfixed must-fix item.

## Decisions
- Seven files clashed. Where both sides added something, both were kept (imports, the advance list filters: the new UI's paid-date range plus Ramprasanth's `tripId`).
- The new UI moved the trip board row into `components/trips/board-row.tsx` and the vehicle tabs into `components/fleet/vehicle-360-tabs.tsx`; Ramprasanth's row and tab changes were carried into those files rather than the old inline code.
- Ramprasanth removed the late warnings (delay badge, "+n min") in favour of the journey line; that removal is kept in the new screens.
- CI: the workflow token also gets `pull-requests: read`, which gitleaks needs on a pull request (approved by Karthick, 2026-12-17).
- Roles (Karthick, 2026-12-17): Karthick is the lead and merges into `main` after re-testing with the new `lead-review` skill; Ramprasanth builds on branches and opens pull requests. The guard stays light (reminders only).
- The branch includes the agent workflow (`.claude/`) because it was cut from `chore/agent-workflow`.

## Checkpoints
- Checkpoint: PASS 05c80d1 (frontend and backend standards, API cost; must-fix items fixed in 267676d: trip advances index, error state, exact total)
