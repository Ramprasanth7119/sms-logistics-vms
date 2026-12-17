# Trip finance status (Unbilled / Billed / Paid)

Status: approved
Branch: feat/trip-finance-status
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## 1. Outcome
Finance opens a completed trip, marks it Unbilled (with a reason), Billed (bill date, invoice number, credit days 0 to 15, due date = bill date + credit days, days left) or Paid (paid date); admin sees the status on the trips list and trip page; a billed trip with 3 days or fewer left raises one in-app notification per day.

## 2. Goals and non-goals
- Goal: client items 4 and 7 (16 Dec 2026 meeting), built on `trips.invoiceId`, `BillingService` and the alerts module.
- Non-goal: filtering the trips list by payment status, a payment report, Excel export columns (not asked).
- Non-goal: browser check (no live DB in this run).

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| viewer, driver, vendor_operator | read status via `trip.read` only | 403 on PUT |
| tenant_admin, operations_manager | read status on list and trip page | PUT only if they hold `invoice.manage` (see Questions) |
| finance_manager | edit status | 200 |
| daily cron (system) | raises the reminder | in-app alert to tenant_admin and finance_manager (rule `finance_event` recipients) |

## 4. Happy path
1. Trip completes; it shows "Unbilled".
2. Finance picks a reason (POD not received, ...), later enters bill date, invoice no., credit days.
3. Trip shows "Billed - N days left"; at 3 days left the daily scan raises a notification.
4. Finance enters the paid date; trip shows "Paid".
5. If the invoice is made in VMS, issuing/paying/cancelling it moves the trip status itself.

## 5. Contract
- `PUT /api/v1/trips/:id/billing`, access `invoice.manage`, body `tripBillingUpdate` (discriminated on status; credit days 0..15; reason `other` needs a note; paid date not before bill date). Response `TripBilling`.
- `TripListItem.billing` (optional) on `GET /trips`, `GET /trips/:id`: status, reason, note, bill date, invoice number, credit days, due date, paid date, daysLeft, source (`manual` | `invoice`).
- Collection `trips`: new `billing` sub-document (default `null` = Unbilled, no reason), new index `trips_billing_due_idx` (partial on `billing.status: billed`). No migration needed (null/missing = Unbilled); the index builds on startup.
- Audit event `trip.billing_updated`.
- Invoice sync inside the invoice transactions: issue sets Billed (invoice date, number, credit days = due - invoice date, source invoice); full payment sets Paid with the payment date; cancel clears it.
- Job: `finance` step of the alert scanner (every 30 min) raises `finance_event` alert `trip-due:<tripId>:<today>` (`once`) for billed trips with due date <= today + 3 (overdue included).
- UI: `components/trips/trip-finance.tsx` (panel on the trip page, pill on completed rows of the history list), Warm bento kit.

## 6. Acceptance criteria
1. No session: 401. viewer/driver/operator: 403. Tenant B admin: 404, nothing stored. (test: phase12-trip-billing "refuses signed-out ...")
2. Billed with credit days 7 stores due = bill date + 7 and shows daysLeft. (test: "Billed stores ...")
3. Credit days 16, bad date: 422. Reason other without text: 422.
4. Trip not completed or on a VMS invoice: 409.
5. Issue / pay / cancel of a VMS invoice moves its trips Billed / Paid / Unbilled.
6. Scan raises one alert for a trip due in 3 days (twice scanned = one), one for overdue, none for 4 days or Paid. (test: "payment due reminder")
7. Date maths: `packages/domain/src/trip-billing.test.ts`.

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|
| 1 | Trip on a VMS invoice, finance edits by hand | refused 409: invoice is the source | developer 2026-12-17 (recommended) | yes |
| 2 | Invoice cancelled | trip back to Unbilled, reason empty | developer 2026-12-17 (recommended) | yes |
| 3 | Manual entry for a trip not yet completed | refused 409 | developer 2026-12-17 (recommended) | yes |
| 4 | Billed past due | reminder keeps coming daily as "overdue by N days" | developer 2026-12-17 (recommended) | yes |
| 5 | Credit days on a VMS invoice above 15 | stored as is (cap is for manual entry only) | developer 2026-12-17 (recommended) | no |
| 6 | Partial invoice payment | trip stays Billed until the invoice is fully paid | developer 2026-12-17 (recommended) | no |
| 7 | Old alerts of earlier days after a trip is Paid | left to age out (not auto-resolved) | developer 2026-12-17 (recommended) | no |

Groups swept with nothing found: sync/offline (the field rides the existing trip sync spec; the offline copy treats a missing `billing` as unknown, no pill shown).

Pre-mortem: a customer pays but finance forgets the entry, so reminders keep coming; accepted, that is what the reminder is for.

## 8. Alternatives considered
1. Derive everything from invoices only: rejected, the client's sheet has bills made outside VMS.
2. New permission `trip.billing`: rejected, adding permissions is an owner decision; reuse `invoice.manage`.

## 9. Owner decisions
See Questions for the lead.

## Questions for the lead
1. Permission: the PUT uses `invoice.manage` (finance_manager). Should tenant_admin / operations_manager also edit, or a new `trip.billing` permission be added? Built meanwhile: `invoice.manage` only; everyone with `trip.read` reads.
2. Credit-day cap 0-15 versus a customer's `paymentTermsDays` (default 30 on VMS invoices): cap applies to manual entries only; VMS invoices keep their own terms. Confirm.
3. Money rule: when an invoice is only partly paid the trip stays Billed. Confirm, or per-trip allocation is needed.
4. Unbilled reason list is fixed to the five the client named; reasons editable per tenant later?
5. Reminder recipients are the existing `finance_event` rule (tenant_admin, finance_manager, in-app). Add vendor or ops roles?
6. Index `trips_billing_due_idx` is created on app start against live `trips` (small partial index, no data breaks it). Owner to confirm the deploy.

## Checkpoints
Checkpoint: PASS 935534a 2026-12-17 typecheck (web), eslint on changed files, domain unit test, integration phase12-trip-billing + phase6-jobs; reviewers: self-review (subagent) for backend, database (new partial index), frontend; 0 must-fix. Browser check not run (no live DB).

Re-verified by checker 2026-12-17: web tsc, eslint, domain trip-billing (3), integration phase12-trip-billing (9), phase6-jobs (7), phase7-queries (11), phase3-money (15) all pass; no fixes needed.
