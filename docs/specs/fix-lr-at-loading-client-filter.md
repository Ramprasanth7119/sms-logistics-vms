# LR number at loading, and a client filter on payments

Branch `fix/lr-at-loading-client-filter`, on top of `feat/fewer-clicks` (PR #23). Short form: screens, and one optional filter on an existing list. Asked by Ram on 2026-12-20: the LR number is added at loading, so do not ask for it while creating a trip; and let payments be viewed per client (MRF, Apollo, Apollo DC) with a dropdown.

No change to sign-in, roles, money rules, the audit log, stored data or packages.

## What changes
1. **Create trip** (quick form and full form) no longer asks for the LR number. Editing a trip still has it.
2. **Adding it at loading:** the "Add LR" button that the trips list has is now also at the top of the trip page. It takes the number and the LR copy together.
3. **Trip sheet:** the LR column stays, because it is also where the number is typed for existing trips. On the empty new row it now reads "At loading". A pasted Excel row may still carry an LR number.
4. **Billing & payments > Trip payments** and **Trips > Payments:** the client dropdown moved above the totals, since it changes them too.
5. **Invoices** and **Payments** tabs have the same client dropdown, with 3PL customers in their own group. The invoices Excel follows it.
6. `GET /finance/payments` takes an optional `customerId`. Same permission (`finance.read`) as before.

## Limits
- The summary at the top of Billing & payments (Receivable, Payable, GST) stays for all clients.
- A client only pays us, so choosing a client on Payments leaves "Paid" (to suppliers), and "Paid" clears the client.
- The API still accepts an LR number when a trip is created (Excel import and the sheet use it).

## Questions for the lead
None.
