# Fix: lead review findings on PRs #3 to #10

Status: approved
Branch: fix/lead-review-pr3-10 (stacked on fix/demo-browser-check, PR #10, which contains #3 to #9)
Approved-by: Karthick (lead), 2026-12-19 ("you fix and commit and push")
Form: full (money, trips, permissions, database)

## Outcome
The nine stacked pull requests can be merged into main without wrong money, lost trip data, slow unindexed queries or a client-login information leak. Merging this branch merges #3 to #10 with the fixes.

## Checks
1. Trips sheet: editing From or To keeps the other stop's coordinates, site and geofence; a trip with more than two stops, or one already started, is not re-routed from the sheet; a second quick edit on the same row does not conflict; a failed edit keeps what was typed; changing the vehicle keeps the driver; driver phones are masked.
2. Trip finance: a trip marked Billed or Paid by hand is not offered for a VMS invoice and cannot be put on one; the billing PUT needs the current version (409 when stale) and the audit row keeps the full previous billing; default dates use the IST day.
3. Cards: a card cannot be re-assigned from a date earlier than lines already matched to it; a statement fill that matches an existing fuel entry on the same vehicle and day is flagged, not posted twice; an inactive card never matches; a duplicate submit returns a per-line duplicate, never a 500; money shown with formatMoney.
4. Client logins: a Department login cannot learn whether a staff email exists or attach an existing staff account; changing a customer's parent or status takes effect on the next request and is audited with old and new parent; a deleted or inactive customer gives its logins no trips; a client login cannot open /account.
5. Indexes and queries: every new partial index uses a filter the planner can prove (`$gt: ""`); invoice updates use a new `trips_invoice_eq_idx` (the existing `trips_invoice_idx` on live is left alone); the client trip list has a `customerId, _id` index and filters payment by `billing.status`; the indent count report matches on an indexed field first.
6. Typecheck, lint, unit tests and the full integration suite pass, with regression tests for 1 to 4.

## Decisions
- One fix branch on top of the stack instead of commits on each of Ramprasanth's branches: no rewriting of pushed branches, and one place to review.
- Settle trip (#8): no new money rule was invented. Whether a cancelled trip may be settled, and what happens to a leftover balance, stay open for the lead (spec feat-trip-report-stages Q1, Q2).
- The other "Questions for the lead" in the specs keep their built defaults; they are listed in the pull request.

## Questions for the lead
- See the list in the pull request description (permissions, money rules, exports, MFA for the Department login).

## Checkpoints
- 2026-12-19, range 51ecc8b..88769e1. Full suite: packages build, typecheck, lint (one warning that was already there), package tests, hook tests, unit 102/102, integration 227/227 run alone (two timing tests failed only while the package tests ran at the same time and passed when rerun). Reviewers: frontend no must-fix; database no must-fix; backend one must-fix (creating a child customer did not refresh client access), fixed in 88769e1 with a test that fails without it. Browser on local vms_dev at 1440 and 390: ten screens with no errors and no sideways scroll; sheet edits saved three times in a row with the pickup position kept (the first try found the stale-copy bug fixed in 4312e75); a duplicate fuel fill held back, then posted with "Separate fill"; a back-dated card move refused; a trip marked Billed then Paid by hand, version 1 to 3, with the full previous billing in the audit row. A client-role redirect from /account was checked by code reading only (no client login locally). Checkpoint: PASS 88769e1
