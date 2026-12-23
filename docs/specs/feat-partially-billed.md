# Partially billed: a trip with some payment received

Branch `feat/part-billed`, on top of `main` (0152c10). Short form: a fourth payment state for completed trips, with a plain explanation. Decided by Ram on 2026-12-22 (open question FIN-13 / Q15): a part-paid trip does not show as "Billed"; it shows as "Partially billed".

No change to sign-in, roles, the audit log or the VMS invoice rules. No stored-data migration: a trip without the new fields behaves as before.

## What changes
1. **New state "Partially billed"** (key `part_paid`): the bill was raised and some money came in, but not all. It is not stored as a status: a Billed trip with `receivedAmount` above 0 (and `billedAmount`, the freight at that time) is shown as Partially billed. So the overdue rule, the due-date reminders and every "billed" query keep working.
2. **Manual billing** (trip page > Payment status > Update): new option "Partially billed (some money received)" with "Amount received so far". Rules: freight must be entered; amount more than 0 and less than the freight; all of it received means choose Paid; nothing received means choose Billed. Saving Billed or Paid clears the amount.
3. **VMS invoices:** the invoice records payments per invoice, not per trip. When an invoice is part-paid, each trip's received amount is the paid part of the invoice spread over its freight pro rata (rounded to paise, always below the freight). Paid in full makes the trips Paid as before. A trip without freight stays Billed.
4. **Explanation:** a tooltip on the badge and a line under it on the trip page: "Billed · Rs 2,000 received of Rs 5,000 · Rs 3,000 still due by 25 Dec 2026". The Trip Desk (no money details) sees "Partially billed" and "Some payment received, balance due", with the due date.
5. **Totals and filters:** new tile and filter "Partially billed". It is a part of Billed (like Overdue): the whole freight stays in Billed (receivable) and in Overdue past the due date. Every total now also carries `received` (Paid: all freight; Partially billed: the part received), shown on the tile as "Rs X received". Dashboard demo totals, the offline filter and client dues carry the new key.
6. **Excel:** trips export "Payment status" reads "Partially billed"; the Trip Desk export too.

## Where to check
- Trip page `/trips/view?id=...` (completed trip): Payment status panel.
- Trips > Payments `/trips?view=payments` and Billing & payments > Trip payments: tile, filter, list note.
- Trips history lists / board: the badge with tooltip.

## Limits
- The client portal still shows a part-paid trip as "Billed" (its own three states; not asked).
- The received amount is a snapshot: if the freight is edited later, the stored `billedAmount` is not recalculated.
- Invoice shares are pro rata, not per trip payments; a per-trip split would need allocations per trip.

## Questions for the lead
Money rule decided by Ram 2026-12-22. Judgement calls: (1) kept "Billed" stored and derived the new state, to avoid a migration and keep reminders and overdue as they were; (2) pro rata split for invoices; (3) the client portal is left on three states; (4) amount equal to or above the freight is refused with "choose Paid".

## Checks
Type check 0 errors, lint 0 errors, 142 unit tests, 6 domain tests of the status logic, integration (partially-billed, trip-payments, phase12-trip-billing, payment-questions: 42 tests) pass. Not checked in a browser.

## Browser check (lead, 2026-12-22)
- Local database, finance login, 1440 and 390 px: trip TRP-2026-000001 (freight ₹35,000) set to Partially billed with ₹12,000 received. The trip page shows "Partially billed · 1 day left" and "Billed · ₹12,000 received of ₹35,000 · ₹23,000 still due by 23 Dec 2026", Received so far and Balance due. Trips > Payments shows the new "Partially billed (part of billed)" tile (₹35,000 · ₹12,000 received) and the row badge. No sideways scroll at 390 px, 0 page errors.
