# Trips sheet view

Status: approved
Branch: feat/trip-sheet-grid
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## Outcome
On /trips/sheet (link "Sheet view" on /trips) trips show as one row each in a grid; a cell is edited in place with the keyboard and saved on its own, and the blank top row adds a trip on Enter. At 390 px only the grid scrolls sideways.

## Checks
1. Unit: `apps/web/src/lib/sheet/trip-sheet.test.ts` (keyboard movement, which cells are editable, request built per cell, new-row rules, saving state).
2. Typecheck and lint of the changed files.
3. Browser check at 1440 and 390 px, light and dark: not run (no live database; see PR).

## Decisions
- No new route: cells use PATCH /trips/:id, POST /trips/:id/assign and POST /trips, all with Idempotency-Key and `version`. No integration test needed (no route added or changed).
- Columns: date (planned departure day), vehicle, driver, from, to, customer, LR number, cargo, status. Status is read-only (lifecycle actions have their own routes and permissions).
- Editable by status, mirroring the server: LR and cargo until the trip is closed; date, from, to, customer while draft/scheduled/assigned; vehicle and driver only while draft/scheduled (a swap stays on the trip page). From/To only on two-stop trips (a changed name drops that stop's coordinates, as in the full form).
- New date keeps the old time of day; a new trip departs at 09:00 on its date.
- Saves on one trip run one after another so each uses the latest version. A failed save shows the message (toast, tooltip, red cell) and the old value comes back.
- New row needs vendor, date, from, to; vendor comes from the user's membership or a toolbar select when the user sees several vendors.
- Writes use `online: true` so the sheet shows real errors instead of queueing offline.
- Rows are virtualized with @tanstack/react-virtual; the next page loads near the end.

## Questions for the lead
- Should the sheet get a sidebar entry? Built meanwhile: link from the trips page header only.
- Freight, e-way bill and extra fields are not columns (not in the trips list contract); adding them needs list fields on the server.

## Checkpoints
Checkpoint: PASS e35042d 2026-12-17 self-review (subagent) 0 must-fix fixed
