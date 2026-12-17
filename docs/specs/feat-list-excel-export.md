# Excel export on every list

Status: approved
Branch: feat/list-excel-export
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## 1. Outcome
On Trips, Fleet (vehicles), Drivers, Driver advances, Billing (invoices), Fuel (records) and the Toll tab, and Customers, an "Excel" button downloads the list as a formatted .xlsx (`trips-2026-12-17.xlsx`) that holds the rows matching the list's current filters, for anyone who may read that list.

## 2. Goals and non-goals
- Goal: one server pattern (`modules/exports/list-export.ts` + `sheet.ts`) and one client button (`components/common/export-excel-button.tsx`) reused by every list.
- Goal: header bold and frozen, column widths, money as numbers formatted `₹#,##0.00` from decimal strings (no summing), dates `dd-mm-yyyy`, instants as IST wall time.
- Non-goal: the client's own sheet layouts (Today Booking, Indent, Advance book) and the report exports: unchanged.
- Non-goal: a new toll list page (toll is a tab on Fuel & toll; it exports the entries list filtered to the Toll category).
- Non-goal: exporting the client-side pace chips on Trips (see Decisions).

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| driver (`driverA`) | no list permission except trips (their own) | 403 on vehicles, drivers, advances, invoices, fuel, entries, customers |
| `operatorV1` | no `finance.read` | 403 on invoices and entries export |
| role that reads the list | exports exactly the rows the list shows | .xlsx |
Each export route uses the permission of the list's own route (`trip.read`, `vehicle.read`, `driver.read`, `advance.read`, `finance.read`, `fuel.read`, `customer.read`) and the list's own service, so tenant and vendor scoping (`col()`) are the list's.

## 4. Happy path
1. User filters a list (tab, search, vendor) and clicks Excel in the page header.
2. Browser calls `GET /api/v1/<list>/export?<same filters>`.
3. Server pages the list service (200 per page) up to 20,000 rows or 40 s, builds the workbook, records an audit row, returns the file.
4. The browser saves `<list>-<date>.xlsx`.

## 5. Contract
- Routes (all `GET`, throttle `HEAVY_THROTTLE`, no new permission): `/trips/export`, `/vehicles/export`, `/drivers/export`, `/advances/export`, `/finance/invoices/export`, `/fuel/transactions/export`, `/finance/entries/export` (toll tab and any entries list), `/customers/export`. Query = the list's query schema without `cursor`/`limit` (`schema.omit`), so unknown filters are a 400.
- Response: `200`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `content-disposition: attachment; filename="<name>-<YYYY-MM-DD IST>.xlsx"`, `cache-control: no-store`, `x-export-truncated: true` when cut.
- Cap: 20,000 rows or 40 s of reading; when cut, a note row under the data says so.
- Audit: `list.exported` (entity `list`) with list name, filters, row count, truncated flag, in its own `tx()` (same as `report.exported`).
- No collection, index, contract or permission change.
- Screens: header button on `/trips`, `/vehicles`, `/drivers`, `/advances`, `/customers`; panel button on Billing invoices, Fuel records and the Toll tab.

## 6. Acceptance criteria
1. Signed out, `GET /<list>/export` gives 401. *(test/integration/list-exports.test.ts "rejects a signed-out caller")*
2. A role without the list's permission gets 403. *("refuses a role that cannot read the list")*
3. Trips export honours view, status and search and the vendor scope; another tenant gets none. *("trips: ...")*
4. An unknown filter value gives 400 without echoing it. *("rejects a filter it does not know")*
5. Money cells are numbers with the ₹ two-decimal format, dates `dd-mm-yyyy`, header bold and frozen. *(sheet.test.ts; list-exports "trips", "invoices")*
6. Vehicles, drivers, advances, invoices, fuel, entries (toll) and customers honour their filters and scoping. *(list-exports.test.ts)*
7. Over the cap, the file holds the cap and a note. *(collect.test.ts, sheet.test.ts)*
8. An export writes an audit row. *("writes an audit row for an export")*

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|
| 1 | More than 20,000 rows | cut, note row + header | developer 2026-12-17 (recommended) | collect.test.ts |
| 2 | Pace chips on Trips are applied in the browser | not exported; the file holds the whole tab (`delayed` filter is server-side and is passed) | developer 2026-12-17 (recommended) | none (UI note) |
| 3 | Search / cursor misuse | zod query, 400 | `.claude/rules/backend.md` | list-exports.test.ts |
| 4 | Money from decimal strings | `fixed()` then number, no summing | `.claude/rules/backend.md` | sheet.test.ts |
| 5 | Excel formula injection (a name starting with `=`) | values are written as strings, never formulas (ExcelJS writes strings as shared strings) | developer 2026-12-17 (recommended) | none |
| 6 | Driver phone / licence number in the drivers file | included only because the Drivers list shows them to the same permission | developer 2026-12-17 (recommended) | none |

Groups swept with nothing found: sync/offline (n/a, online download only), cron (n/a), schema (n/a: no collection change).

Pre-mortem: a list service whose page is slow (trips journeys) could use the 40 s budget; the time cut keeps the response inside 60 s and the file says so.

## 8. Alternatives considered
1. A new report per list in `REPORTS`: rejected because the reports have their own filters and would not match what the user sees on the list.
2. Client-side export from loaded rows: rejected because only the first page is loaded.

## 9. Owner decisions
| # | Question | Blocks? | Answer |
|---|---|---|---|
| 1 | Should list exports also require `report.export`, as the report exports do? Built with the list's read permission only, as asked. | No | open |

## Changes after approval

## Questions for the lead
- Permission: exports use the list's read permission (no `report.export`). Should a role such as viewer or vendor operator be able to download? Built as asked; narrowing it is one line per route.
- Audit: a new action name `list.exported` is written for each download. Confirm the name.
- Browser check not done (no database in this worktree).

## Checkpoints

Checkpoint: PASS pending-sha 2026-12-17 self-review (subagent) 2 must-fix fixed (vehicles page query typing; integration test used invalid status and 400 instead of 422)
