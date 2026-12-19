# Fix: layout pass on every screen, and one client dropdown

Status: in review
Branch: fix/ui-layout-pass (on top of fix/demo-browser-check, so it contains #2-#10)
Approved-by:

## Outcome
Every screen fits phones, laptops and large monitors with no cut-off text or overlapping controls, and every client dropdown offers MRF, Apollo and Apollo DC, with all other customers treated as 3PL (external).

## What changed
1. Layout: headings, filters, tabs, figures and table rows wrap or scroll inside their own box instead of being cut off. Long page titles have a short form on the phone top bar.
2. Client dropdown: one shared list in `lib/clients.ts`, used by every screen that filters or picks a client. 3PL customers stay available where they are needed, such as a new invoice or a rate.
3. Labels: "vendor" was used for the owner of a truck and read like the customer. These labels now say "Truck owner", and the vendor filters are gone from the lists.
4. Client login payment status: it kept showing "Unbilled" after finance marked the trip Billed, because it read only invoices. It now reads the status finance enters on the trip first. Test added in `client-logins.test.ts`.
5. Dark mode: faint labels on the analytics page are readable.

## Decisions
- No API, permission or stored data change, apart from the read fix in 4.
- Milk is a separate application, so it is not in the list (Ramprasanth, 2026-12-19).

## Questions for the lead
- The three main clients are a fixed list in `lib/clients.ts`. Is that fine, or should an admin be able to change it in Settings? Recommended: keep it fixed for now.
- Older trips for other customers, such as Britannia, have no 3PL mark. Should we mark them? It is a step on the live database, so it is yours to decide and run.

## Checkpoints
Checkpoint: PASS 0fb2d04 2026-12-19 frontend, backend 1 must-fix fixed
- Must fix, fixed after that commit: in Create trip, "Not set" for the client jumped back to MRF. The rates import had the same fault.
- Judgement, fixed: clearing the client in the sheet also clears the 3PL mark; the 3PL list is built in one place.
- Judgement, kept: a new sheet row takes the client chosen in the filter; the open dropdown keeps its soft shadow.
