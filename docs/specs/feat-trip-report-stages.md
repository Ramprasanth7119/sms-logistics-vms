# Trip report, destination unloading times, trip advance settlement

Status: approved
Branch: feat/trip-report-stages
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## 1. Outcome
On a trip page the user downloads that one trip's report (PDF or Excel), sees every stage with status, time and who did it, sees "Reached destination at <time>" with "Unloading started" and "Unloading finished", and finance settles the trip's advances in one step from a trip-level summary.

## 2. Goals and non-goals
- Goal: per-trip report (stages, stops, LR, advances, journey) reusing the Trip History PDF code, plus Excel.
- Goal: unloading start/finish times on the drop stop, on the trip page and the trips list row.
- Goal: trip-level advance summary (given, settled, pending, recovered, balance) and "Settle trip" for finance.
- Non-goal: new trip statuses (decision below). Non-goal: writing off or auto-recovering a balance (owner money rule, see Questions).
- Non-goal: offline queueing of unloading times (online action only for now).

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| any trip reader | download the report (advances part only with `advance.read`) | 200 |
| trip.start / trip.complete holder | record unloading started / finished | 200 |
| finance without trip.start/complete | cannot record unloading | 403 |
| `advance.pay` (finance_manager, tenant_admin) | Settle trip | 200 |
| operations_manager, vendor_operator | Settle trip | 403 |
| other tenant | any of the above | 404 |

## 4. Happy path
1. Trip arrives (manual or GPS): trip `arrivedAt` and the drop stop `arrivedAt` / `arrivalSource` are set (existing).
2. Operator taps "Unloading started", later "Unloading finished" on the Destination panel.
3. Anyone with trip.read taps "Download report" (PDF) or "Excel".
4. Finance opens the trip, sees the advance totals, taps "Settle trip": every submitted settlement on the trip's paid advances is approved.

## 5. Contract
- `GET /api/v1/trips/:id/report?format=pdf|xlsx` (default pdf), access `trip.read`, HEAVY_THROTTLE, writes audit `trip.report_exported`.
- `POST /api/v1/trips/:id/stops/:stopId` (existing): `action` now also `unload_start` | `unload_end` (contracts `stopActionRequest`). Rules: drop stop only, trip `running` or `arrived`, stop already reached, time not before arrival, finish not before start, finish needs start, repeats change nothing. Writes trip event `unloading_started` / `unloading_finished` and audit `trip.unloading_started` / `trip.unloading_finished` (same tx).
- `POST /api/v1/trips/:id/settle-advances`, access `advance.pay`: in one `tx()` approves each submitted settlement through `decideSettlement` (its own audit rows and driver notifications) and writes audit `advance.trip_settled` (entity trip). 409 when nothing waits. Returns `{ approved, summary }`.
- Collections: `trip_stops` gets `unloadStartedAt`, `unloadFinishedAt` (Date, missing on old rows and read as null; no index, no migration). No new index.
- Contracts: `tripStopItem` and `tripListItem` get optional nullable `unloadStartedAt` / `unloadFinishedAt` (optional so trips cached offline still parse).
- `@vms/domain` `trip-report.ts`: `buildTripTimeline`, `tripEventLabel`, `destinationSummary`, `summarizeTripAdvances` (exact decimals with `sumDecimals`).
- Screens: `/trips/view` (Download report + Excel buttons, Destination panel, Stages timeline replaces the History panel, advance summary and Settle trip), `/trips` row (reached / unloading line).

## 6. Acceptance criteria
1. Signed out `GET /trips/:id/report` is 401; tenant B gets 404. (test/integration/trip-report-stages.test.ts "refuses a signed-out caller ...")
2. `format=pdf` returns `application/pdf` starting `%PDF-`; `format=xlsx` returns the xlsx content type; each writes one audit row. (same test)
3. An unknown format is 422 without echoing it. ("rejects an unknown format")
4. The Excel file has Summary, Stages, Stops, Advances sheets with the stage labels and who did them. ("holds the stages ...")
5. `unload_end` before `unload_start` is 409; start then end store both times, show on the trip and the list, write both audit rows; a repeat changes nothing. ("records started then finished ...")
6. Unloading on the pickup, on a completed trip, before arrival, from tenant B (404) or finance (403) is refused. ("refuses the pickup stop ...")
7. Finance settling approves the waiting settlement: totals given 1000.00, settled 400.00, pending 0.00, balance 600.00; ops and operator get 403, tenant B 404; second call is 409; audit `advance.trip_settled` read back. ("lets finance approve ...")
8. Timeline order, labels, who, reason, destination minutes and the exact-decimal summary are unit tested (packages/domain/src/trip-report.test.ts).

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|
| 1 | Unloading time earlier than arrival | refused (validation) | developer 2026-12-17 | code path, covered by unload checks |
| 2 | Same action twice (retry) | no-op, nothing rewritten | .claude/rules/backend.md | acceptance 5 |
| 3 | Trip with no advance permission for the caller | advances part left out of the report | .claude/rules/security.md | code |
| 4 | Advance of a type that needs no settlement | counted in "given", never in "balance" | existing `tracked()` rule | domain unit test |
| 5 | Rejected / cancelled advance | counts for nothing | existing UI rule | domain unit test |
| 6 | Event times equal | stored order kept | developer 2026-12-17 | domain unit test |

Groups swept with nothing found: concurrency (unload updates one stop row, settlements reuse decideSettlement's version bump on the advance), dates (instants only, shown in tenant time zone), offline/sync (unloading is online only; sync parser accepts the new actions harmlessly).

Pre-mortem: a driver-scope user could download a report; they only see their own trips (service filter) and never the advances part (no `advance.read`). A trip with hundreds of events makes a long PDF: sections paginate, nothing is cut.

## 8. Alternatives considered
1. New trip status "unloading": rejected, the trip status machine, board and reports key on `arrived`; two stop timestamps give the same information with no migration.
2. Separate unloading route: rejected, the stop route already exists and carries the arrival times.
3. Settle trip also recovering the balance: rejected, a money rule (see Questions).

## 9. Owner decisions
| # | Question | Blocks? | Answer |
|---|---|---|---|

## Decisions
- No new trip status: unloading is two timestamps on the drop stop; "Reached destination" stays the existing `arrivedAt`.
- Stage data used (existing, no new storage): `trip_events` (type, at, source, actorName, payload.reason / payload.stop) for status, time, who; `trip_stops` (arrivedAt, arrivalSource, departedAt, plus new unload times) for stops; `trips` (LR, e-way bill, times, distances), `trip_segments` for vehicles; `driver_advances` + `advance_settlements` balance for advances. The two new events use the same `trip_events` table.
- The trip page "History" panel became "Stages" (status pill, time, by whom); same data, no redesign of other panels.
- Report advances section only for callers with `advance.read`.
- "Total given" counts paid advances only (an unpaid request is shown separately as "requested").

## Questions for the lead
1. Settle trip only approves settlements already submitted. What should happen to a balance still with the driver: recover it (cash/UPI), deduct from salary, or write it off? Built meanwhile: the balance is shown and left open; nothing is auto-recovered or written off.
2. Should "Settle trip" be allowed while the trip is still running, or only after it is completed? Built meanwhile: any time (it only approves what the payee/office already submitted).
3. Should operations staff (not only drivers/trip.start holders) be able to record unloading, and should finance? Built meanwhile: `trip.start` or `trip.complete` holders only (finance refused).
4. Unloading actions work online only. Add them to the offline queue for drivers?

## Checkpoints
Checkpoint: PASS 7727286 2026-12-18 self-review (subagent) 0 must-fix fixed
