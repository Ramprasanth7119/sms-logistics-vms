# Edge-case catalogue (SMS Logistics VMS)

The edge-case analyst walks every group against the happy path and answers each with findings or "n/a: <reason>".

## 1. Access and roles
- Signed out, an expired session, a user whose role was just changed (the access cache is per process).
- The lowest role that can reach the screen: `viewer`, `driver`, `vendor_operator`.
- Vendor scope: a vendor user sees only its vendor's vehicles, drivers and trips (`col()` scope). A tenant user sees every vendor.
- The finance portal (`/finance-login`, `finance_manager`) and the driver's own `/account` portal see only what they own.
- The platform admin acting across tenants (`access: "platform"`).

## 2. Input and boundaries
- Empty, one, the maximum; very long text; Unicode in names and places; leading and trailing spaces.
- Vehicle registration formats and spacing (`TN 39 AB 1234` vs `TN39AB1234`), duplicates differing only by case or spaces.
- Numbers: zero, negatives, decimals beyond two places, a comma in an amount typed from Excel.
- Ids that do not exist, belong to another tenant, or are not UUIDs.

## 3. State and lifecycle
- One-at-a-time rules: one active trip per vehicle or driver, one open assignment, one current document. What happens on the second?
- Allowed transitions and the illegal ones: trip statuses are in `TRIP_STATUSES` (`packages/contracts/src/trips.ts`: draft, scheduled, assigned, dispatched, running, arrived, completed, cancelled, aborted, on_hold); advances move through paid, submitted, settled, rejected and recovered.
- Editing or deleting something that others depend on (a vehicle with trips, a lane with rates, a driver with an unsettled advance).

## 4. Concurrency and idempotency
- Double tap on Save; a retry after a timeout (`Idempotency-Key`).
- Two dispatchers editing the same trip or board row at once (which write wins, and is the loser told?).
- The offline phone replaying a queued write after the office already changed the record.

## 5. Time and dates
- IST business dates (`todayIST`), month ends, a trip that crosses midnight, the cut-over date 2026-10-09 (Excel before, VMS after).
- Half-open ranges in reports; a filter for a month with no data.
- Document expiry (permit, insurance, fitness) exactly today.

## 6. Money
- Decimal strings end to end; sums over many rows; rounding to paise; negative adjustments.
- Advances: partial settlement, over-settlement, recovery after a trip is cancelled.
- Rate card: a lane with no rate, a changed rate mid-month, which rate a past trip keeps.

## 7. Offline, network and partial failure
- The driver's phone offline: queued writes, conflicts on sync, a write the server refuses on replay.
- A request that passes 60 s on Vercel; a cron run that fails half-way and runs again next day (must be safe to repeat).
- A side effect (mail, live event) that must happen only after the transaction commits.

## 8. External inputs: Excel import and GPS
- Excel: a wrong sheet, renamed columns, merged cells, a 3 MB limit, formulas instead of values, rows that match an existing record (conflict), undoing a batch.
- GPS: points out of order, duplicate points, a device that goes silent, a jump across the map, a vehicle with no device; the demo simulation must never write to real tracking data.

## 9. Data volume and performance
- Trips, telemetry points, finance entries and audit rows grow without bound: is the query capped and indexed?
- A report over a full year; an export with tens of thousands of rows; the dashboard on a tenant with no data.

## 10. Security and abuse (STRIDE)
- Spoofing a role or vendor; tampering with an id or amount in the body; repudiation (is it audited?); information disclosure in errors or exports; denial of service through big uploads or wide date ranges; elevation by calling an API the UI hides.

## 11. Personal data
- Driver phone numbers, licence numbers, bank details: shown only where needed, masked in lists, never in logs, URLs, exports others can open, or error messages.

## 12. Screen states
- Loading, error, empty, offline, a long list, a narrow phone (390 px), dark theme, keyboard only.

## 13. Audit and observability
- Which change writes an audit event; what a support person needs to see in the logs without personal data.

## 14. Rollout
- Existing documents that lack the new field (stored as explicit `null`); a new unique index that live data may already break (dry-run check first); a `scripts/migrate.ts` step the owner must run; anything that needs a Vercel env var.
