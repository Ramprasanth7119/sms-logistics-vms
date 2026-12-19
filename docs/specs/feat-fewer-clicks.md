# Fewer clicks and fixes from a full review

Branch `feat/fewer-clicks`, on top of `feat/3pl-trip-desk`. Short form: screens and small fixes. Asked by Ram on 2026-12-19: check the whole app for bugs and fix them, and look at it as someone who works in Excel today, with almost everything in one click where possible. Ram asked for it overnight, so the spec was written with the code.

No change to sign-in, roles, money rules, the audit log, stored data shapes or packages. Steps that guard money or cannot be undone keep their confirmation.

## What changes

### Bugs fixed
1. **Times were wrong** for anyone whose laptop is not on Indian time, and in the desk Excel (it wrote UTC text). Trip forms, lists, imports and the desk Excel now use the company time zone; the desk Excel has real dates.
2. **Invoice lines** showed the UTC date: a trip completed after midnight in India was dated the day before.
3. **Payments:** the split across invoices stayed on the old customer's or old amount's figures after a change. It now follows the customer, the amount and the open invoices until a split is typed by hand. Sums are in whole paise.
4. **Lists stopped at the first 100 rows** (invoices, bills, payments, entries, fuel records, anomalies, alerts). They have "Show more"; the toll total loads every page before it shows.
5. **"To approve" and "Drafts"** hid entries outside the chosen period, so the list and its count disagreed.
6. **A failed load** looked like "nothing here" or loaded for ever on profit and loss, GST, fuel efficiency and anomalies. It now says so, with "Try again".
7. **Trip sheet:** the client name went blank after adding a row. The picker also matched hidden ids, so "80" listed trucks without an 80.
8. **Two rules for "Near destination"** (chip and row) could disagree: one rule now.
9. **Trip given by a desk to another owner's truck:** the timeline and event still named the old owner.
10. **Alerts:** ticked alerts stayed ticked after the filter changed, so hidden alerts could be acknowledged.
11. **Vehicles menu** hid "Create trip" for a truck without a driver, though the form lets you pick one.
12. The advances report's link now opens that advance; trip payments refresh after Issue.

### Fewer clicks
- **Payment:** "Record payment" on the invoice row and page, filled in with the customer and the balance.
- **Invoice:** the customer's unbilled trips are already ticked (up to the 200 limit). The draft step stays.
- **Trip sheet, like Excel:** typing on a Vehicle, Driver or Client cell opens the list with that text; From and To suggest known places; Enter goes to the next empty cell; after a row is added the cursor is back at the start. It also has an Excel button.
- **Trips:** search by vehicle number; "Repeat trip"; "Create another" keeps the places and client; "Delayed" chip on the dashboard; the LR copy can be attached with the LR number.
- **Toll:** "Record a toll" opens on the Fuel page. **Supplier bill:** a new supplier can be added inside the form.
- **Filters:** "Overdue" invoices, bill due dates, report periods (this month, last month, financial year), Excel on entries. Advances open on "To pay" when something waits.
- **Driver profile:** Call and WhatsApp buttons.

### One more step, on purpose
Cancelling a supplier bill now asks first, because it cannot be undone.

## Limits
- When a desk gives a trip to another owner's truck, a login of the new owner sees the timeline from then on, not the steps before. Showing them would also show the first owner's truck and driver, so it stays as it was (no truck owner logins are in use).
- A trip is found by the vehicle it has now, not by one it was swapped from.
- "Overdue" loads all unpaid invoices and filters in the browser, and its Excel button gives all unpaid invoices: the API has no overdue filter.
- "Repeat trip" does not carry the cargo: the quick form has no cargo field.

## Questions for the lead
None for Karthick. Points for Ram and the client are listed in the pull request.

## Checks
- [x] Integration: desk Excel in Indian time, trip search by vehicle number stays inside each desk's clients, invoice line date
- [x] Unit: trip times with the laptop in New York, Sydney and Los Angeles time
- [x] Browser on a local database: invoice from draft to part paid to paid (to the paisa), bill with a new supplier then cancelled, Excel downloads, typing on the sheet as Operations Head and MRF desk
- Not checked in the browser: "Show more" on money lists with more than 100 rows, a failed LR copy upload

## Checkpoints
- Checkpoint: PASS 9d01390 2026-12-19, screens and server reviewers (run as general agents with the repo's reviewer briefs), 1 must-fix answered: the older timeline steps stay hidden from a new truck owner (see Limits); 6 suggestions fixed
