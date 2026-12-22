# Recover unsettled driver advances, never lose them

Branch `feat/advance-recovery`, on top of main 0152c10. Open question Q13 from the 16 Dec meeting: "When a driver's advance isn't fully settled, do we recover it, deduct it, or write it off?" Decided by Ram on 2026-12-22: implement the best approach that does not make the company lose money.

## What already existed (reused, not rebuilt)
Every paid advance already carries a balance (amount less approved settlements and recoveries), recoveries by cash, bank, UPI or salary deduction post a negative driver expense, "Settle trip" already reports the balance left, and the driver account page lists open advances. The balance was reported but never chased; this feature adds the chasing.

## The rule
1. A settled trip whose advance is more than the accepted expenses leaves a **balance recoverable from the driver**. The trip page says "Rs X to recover from <driver>".
2. Recovery, in order, all recorded as recoveries on the original advance:
   a. cash, bank or UPI returned by the driver (existing "Record return");
   b. **deduction from the next advance:** when finance records the payment of the driver's next advance, the dialog shows what the driver still owes and pre-fills the deduction (capped at the new amount). Finance can see and change it, or set 0. The driver is sent amount less deduction. Oldest advance is cleared first. The deduction reduces the earlier driver expense, so the money is not counted twice;
   c. at month-end, what is still pending stays on the new "Recoverable from drivers" list and is recorded as "Deducted from salary" (existing mode).
3. **Write-off is never automatic.** Only a user who can change organization settings (existing `tenant.settings.update`, i.e. admin) and also pays advances may record "Written off (company loss)", with a mandatory reason of at least 5 characters. It writes an `advance.written_off` audit row and shows on the Recoverable list as a loss line. No new role or permission.
4. Deactivating a driver who still owes money shows a warning in the driver form. It does not block.

## Screens
- **Advances > Recoverable from drivers** (`/advances?tab=recoverable`): driver, trips, amount, age; inactive drivers flagged; total and written-off loss. Needs `advance.read`.
- **Advances > Mark paid** dialog: owed notice and deduction field.
- **Advance detail > Record return**: "Written off" appears for admins only; reason becomes required.
- **Trip page > Advances & payments**: the "to recover" line.
- **Drivers > Edit**, status Inactive: the warning.

## Server
- `GET /advances/recoverable`; `deduct` (optional) on `POST /advances/:id/pay` and on the paid-at-request payment.
- Amounts in paise integers as before. Deduction runs inside the payment transaction; the payment can only happen once, so a repeat is refused and nothing is deducted twice.
- New optional fields on the advance (`writtenOffAmount`, `deductedAmount`): missing means 0, so no migration.

## Questions for the lead
Money rule decided by Ram 2026-12-22 ("best approach without loss"). Judgement calls to confirm with Karthick:
- Write-off allowed to admin only (not finance), reason of 5+ characters. Is a second approver wanted for large amounts?
- Deduction is offered only when finance records the next advance for that driver, and it is capped at the new advance; salary deduction at month-end remains a manual record.
- A deduction is refused if more than the driver owes is entered; amounts waiting for approval are not counted as owed.
- Written-off amounts are not removed from trip expenses (the money was spent); they appear only as the loss line on the Recoverable list, not yet as a line in the finance reports.
- No Excel export of the Recoverable list in this change.
- Deduction on the "already paid" request form is supported by the server but not shown on that form.

## Checks
- [x] Type check (0), lint (0 errors), unit tests, integration `advance-recovery` (3: excess then deduct, cash return, write-off rules), `trip-report-stages` and `phase3-money` still pass
- Also run: phase1-access, phase3-money, phase7-queries, trip-report-stages, trip-desk-logins, list-exports (7 files, 118 tests, all pass); after the fixes below, advance-recovery has 4 tests

## Browser check (2026-12-22, local preview, 1440 and 390 px)
Repro on the combined preview: 1000 trip advance, 400 expense, 600 left. Checked as finance and admin; no sideways scroll and no page errors at either width.
- Trip page, Advances & payments: "Rs 1,500 to recover from Ramamoorthy ..." line shows.
- Recoverable from drivers tab: lists drivers with amount and age; total shown; loss line "Written off as loss" appears after a write-off.
- Mark paid on the next advance (2,000): deduction pre-filled with what the driver owes (1,500.40), "Send the driver 499.60"; after paying, the old advances are cleared and the new one is what the driver holds.
- Money returned (cash, 1,500) clears that advance to 0.
- Write-off: the option appears for admin only (finance sees four modes); the button stays off until the reason has 5+ characters; written off 1,500 shows on the list as a loss.
- Driver form: setting Inactive on a driver who owes shows the warning.

Bugs found and fixed:
1. A deduction that had to clear two older advances failed with "This reference is already recorded on another recovery" (both recoveries used the new advance code as reference, and references are unique). Each now uses "<new code>/<old code>". New integration test covers it.
2. At 390 px the pill tab strip on Advances ran past the screen (it already did for two tabs, worse with three). It now scrolls inside itself.

Not tested: salary deduction at month-end through the screen; deduction on the "already paid" request form (server only).
