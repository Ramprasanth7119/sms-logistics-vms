# Trip payments view for admin and finance

Status: in review (asked for by Ramprasanth, 2026-12-19; read-only)
Branch: feat/trip-payments-view (on top of fix/ui-layout-pass)
Approved-by:

## 1. Outcome
Admin opens Trips, Payments (or the dashboard) and sees how many completed trips are Unbilled, Billed, Overdue and Paid, the freight in each, and each trip's bill number, due date and days left.

## 2. Goals and non-goals
- Why: the status finance enters showed for admin only as a small tag on each History row, with no totals or due amounts, and the finance pages are not in the admin menu.
- Goal: one list with the same figures for admin (Trips, Payments) and finance (Billing & payments, Trip payments).
- Non-goal: changing who may set the status. It stays `invoice.manage`.
- Non-goal: part payments and GST (see section 6).

## 3. Permissions
| Who | Gets |
|---|---|
| signed out | 401 |
| has `finance.read` (tenant_admin, finance_manager, vendor_admin for its own trucks) | totals and list |
| everyone else | 403 on the totals; no Payments tab |

## 4. Contract
- `GET /trips/payments`, `access: { permissions: ["finance.read"] }`, optional `customerId` and `thirdParty`: for `unbilled`, `billed`, `overdue` and `paid`: number of trips, summed freight, and how many have no freight entered. Completed trips only.
- `billed` is everything billed and not yet paid. `overdue` is the part of `billed` whose due date is before today.
- `GET /trips` and `GET /trips/export` accept `payment` = `unbilled`, `billed`, `overdue` or `paid`; it limits the list to completed trips.
- The trips Excel gains Payment status, Unbilled reason, Bill date, Invoice no., Due date, Days left and Paid date.
- No new collection, index, stored field, permission or migration.

- The totals also come per client (`clients`), so Fleet & financial analytics can show Not paid (unbilled and billed), Overdue, Billed, Unbilled and Paid for MRF, Apollo, Apollo DC and 3PL. They cover all completed trips as of today; the page's period does not apply.
- Billing & payments opens on Trip payments for finance, because that is where the daily work is.

## 4a. Also in this branch (review of the layout branch)
- Create trip: "Not set" for the client jumped back to MRF, so it is no longer offered. The rates import had the same fault with "Any customer"; it now keeps the choice.
- Trips sheet: clearing the client also clears the 3PL mark.
- Every client dropdown uses the same list; the client login's two filters use the app's own dropdown.

## 5. Acceptance criteria (`apps/web/test/integration/trip-payments.test.ts`)
1. Signed out 401; a driver, operator and viewer 403.
2. Totals equal the stored freight; a trip with no freight is counted but adds 0; a running trip is not counted; overdue is inside billed.
3. The list for each status holds exactly those trips.
4. Another tenant sees none of them. A client filter limits the totals.

5. The per-client totals add up to the overall totals; a truck owner sees only its own trucks; a client login gets 403.

## 6. Questions for the lead
- The amount is the trip's freight, without GST. On a VMS invoice that is partly paid, the whole freight stays in Billed until the invoice is fully paid, as decided in `feat-trip-finance-status`. Is that right for the client? Built this way for now; Ramprasanth will discuss it with SMS Logistics (2026-12-19).

## Checkpoints
Checkpoint: PASS 9345708 2026-12-19 frontend, backend, database, api-complexity 3 must-fix fixed
- Fixed: one query for the totals instead of four; tests that a truck owner sees only its own trucks and a client login gets 403; a test for the offline payment filter.
- Not added: an index on the payment status. It is a live database step, and one read of the completed trips is enough at this size. The reminder index from feat-trip-finance-status covers billed and overdue.
- The per-client split and the analytics section were added after the reviewers ran: checked by tests and in the browser at 1366, 768 and 390 px.
