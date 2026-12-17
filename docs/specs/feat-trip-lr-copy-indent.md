# LR copy proof, indent type and 3PL trips (client items 9, 10, 11)

Status: approved
Branch: feat/trip-lr-copy-indent
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## 1. Outcome
An operations manager uploads a photo or PDF of the LR copy on a trip (older copies are kept as history, with who and when), marks each trip Actual or Additional and optionally as a 3PL (external client) load, sees an "LR copy" mark, the type and the 3PL mark on the trips list, filters the list by account and indent type, and gets weekly and monthly Actual vs Additional counts per customer (xlsx/csv) plus the type in the existing indent and booking exports.

## 2. Goals and non-goals
- Goal: LR copy upload, history and audit; indent type stored, shown, exported and imported; 3PL marker, filter and export column; counts reports.
- Non-goal: payment status of 3PL trips (another branch builds the finance status).
- Non-goal: deleting an LR copy (anti-cheating: nothing is removed from the app).
- Non-goal: a customer-level 3PL flag (see Decisions).

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| driver (self scope) | cannot attach files to a trip or list a trip's copies | 403 / 404 |
| anyone with `trip.update` and `file.upload` (operations_manager, vendor roles) | upload an LR copy to a trip they can see | 201 |
| anyone with `file.read` | list and open copies of a trip they can see | 200 |
| anyone with `trip.create` / `trip.update` | set indent type and the 3PL marker | 201 / 200 |
| anyone with `report.read` + `trip.read` | counts reports | 200 |

No permission is added or widened: existing `file.upload`, `file.read`, `trip.update`, `trip.create`, `report.read`.

## 4. Happy path
1. On the trip page the user chooses "Upload LR copy"; the file goes through the signed-URL flow (`/files/uploads`, PUT, `/files/:id/complete`) with owner type `trip`.
2. The page lists copies newest first: the newest is current, earlier ones are marked "earlier copy", each with uploader and time.
3. The trips list shows "LR copy" beside the LR number when a copy exists.
4. Create or edit a trip: Indent type (Actual default / Additional) and Account (Own / 3PL).
5. Trips list filters by account and indent type; exports carry the type and 3PL.
6. Reports page: "Actual vs additional trips, weekly / monthly".

## 5. Contract
- `POST /files/uploads` with `ownerType: "trip"`: needs `trip.update` and a visible trip, else 403 / 404. Stores `createdByName`.
- `POST /files/:id/complete`: audit `file.uploaded` plus `trip.lr_copy_uploaded` (entity trip) in the same transaction.
- `GET /files?ownerType=trip&ownerId=` (`file.read`): `OwnerFileItem[]`, newest first; `current` is the first. Self scope: 404.
- Trips: new fields `indentType` (`actual` | `additional`, default actual; absent on old trips = actual) and `thirdParty` (boolean, default false) on create/update (late-editable); list item and detail carry `hasLrCopy`, `indentType`, `thirdParty`. List query filters `thirdParty=true|false`, `indentType`.
- `POST /board/load` accepts `indentType`, `thirdParty` (quick create dialog).
- Exports: `/exports/indent` TYPE column from the trip; booking "Indent Type" filled; new last column "3PL (External Client)" (booking) and "3PL" (indent sheet).
- Import: the indents sheet's TYPE column is stored as `indentType` (ACTUAL / ADDITIONAL).
- Reports `indent_counts_weekly`, `indent_counts_monthly` (period, vendor, customer filters; permission `trip.read`): rows per week (Monday start) or month and customer with Actual, Additional and Total, plus a totals row. Counted on the departure day (started, else planned, else created) in the organization's time zone; cancelled trips left out.
- Collections: `trips` gains two fields, `files` gains `createdByName`. No new index (existing `files_owner_idx` serves the owner lookups; the trips filters ride the existing sort indexes like `vendorId`). No migration: absent means actual / false.

## 6. Acceptance criteria
1. Given a trip and `opsA`, when the file flow runs with owner `trip`, then the file is stored, `file.uploaded` and `trip.lr_copy_uploaded` audit rows exist, and `GET /files` lists it as current. *(test: test/integration/trip-lr-indent.test.ts)*
2. Given a second upload, then both are listed, newest current, the older kept.
3. Given `driverA`, when uploading with owner `trip`, then 403; given no session, 401; another tenant's trip id, 404.
4. Given a trip created with `indentType: additional`, then it is stored, the list item shows it, and `/exports/indent` writes ADDITIONAL; an old trip exports ACTUAL.
5. Given trips of both types, then the weekly and monthly reports count them per customer. *(unit-style integration)*
6. Given `thirdParty` trips, then `GET /trips?thirdParty=true` returns only those and `false` the others.
7. Invalid `indentType` gives 400 without echoing the value.

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|
| 1 | Replacing an LR copy | Never overwrites or deletes; history kept | task brief | 2 |
| 2 | Trips made before the field | Treated as Actual / own | existing data has no field | 4 |
| 3 | Cancelled trips in counts | Left out | like the exports | 5 |
| 4 | Week boundary | Monday start in the organization's time zone | Indian business week | 5 |
| 5 | Customer-less trips | Row "(No customer)" | counts must add up | 5 |
| 6 | Offline-created trip | Carries the two fields; list flags default false | offline model | n/a |

Groups swept with nothing found: money (no amounts touched), sync/cron (none).

Pre-mortem: the weekly report relies on `$dateTrunc` (MongoDB 5+); Atlas and the in-memory test server support it. A very large period is capped by the existing 5000-row report limit.

## 8. Alternatives considered
1. Customer-level 3PL flag: rejected because one customer can have both own and 3PL loads and the brief says mark the trip; the trip flag is also what the filter and exports need.
2. A separate `lr_copies` collection: rejected because the files module already holds owner, size, type, uploader and time, and the owner index exists.

## 9. Owner decisions
| # | Question | Blocks? | Answer |
|---|---|---|---|
| 1 | See Questions for the lead | no | built with the recommended default |

## Decisions
- 3PL is a boolean `thirdParty` on the trip (recommended in the brief), set by anyone who can create or edit trips.
- LR copies are files with owner type `trip`; there is no other kind of trip file yet. If one is added, a `purpose` field will be needed.
- The uploader's name is stored on the file row (snapshot) so history needs no user lookup.
- Reports are two report keys (weekly, monthly) so the existing generic report page, csv and xlsx export work unchanged.
- The "LR copy" mark is a lookup of files for the page's trip ids (one indexed query per list page).

## Changes after approval

## Questions for the lead
1. Who may upload an LR copy? Built: anyone with `trip.update` (not drivers). Should drivers upload it from their phone? That would need a permission decision.
2. Should an LR copy be deletable by a manager? Built: no deletion anywhere (proof).
3. Exports: a new last column "3PL (External Client)" was added to the booking sheet and "3PL" to the indent sheet, which changes the client's sheet layout. Keep, or drop the column and show 3PL elsewhere?
4. Counts are by departure day and exclude cancelled trips; confirm with the client.
5. Live data needs no migration (absent means actual / own). Nothing to run on the live database.

## Checkpoints

Checks status: typecheck, lint and tests were NOT run (the npm install in this worktree had not finished after the 15 minute wait, so workspace packages did not resolve). CI and the lead must run them. No checkpoint line is recorded for that reason beyond the self-review below.

Checkpoint: SELF-REVIEW (subagent) 2026-12-17, checks not run (install unfinished); reviewers not run; 0 must-fix found by reading.
