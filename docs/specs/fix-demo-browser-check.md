# Fix: layout issues found in the browser check of PRs #2-#9

Status: done
Branch: fix/demo-browser-check (on top of feat/client-logins, so it contains #2-#9)
Approved-by:

## Outcome
The trip page and the Fuel page fit a 390 px phone without sideways scrolling, and the Stages panel says why it is empty instead of showing only a heading.

## How the check was run
- A private MongoDB on this laptop (port 27027, database `vms_local_demo`), never the live `sms_vms`. The app ran from a worktree with no `.env` file, with local settings and throwaway keys passed in.
- Data: the client's own sheets loaded with `npm run db:import` (Today Booking, Indent Sheet, MRF truck details): 44 vehicles, 37 drivers, 78 trips, 49 advances. Then `seed.ts client-customers`.
- Headless Chrome (Playwright) at 1440 and 390 px, light mode, plus dark mode for the sheet view, the trip page and Cards. Fifteen screens: dashboard, trips, sheet view, a completed trip, an assigned trip, cards, vehicles, drivers, advances, fuel, billing, finance, customers, reports, users. No console errors and no failed requests on any of them.
- API: trip report PDF and Excel (200), weekly and monthly indent counts (200), trips list Excel export (file downloaded).
- Client logins: two client logins were made through `/users` on the real customers MRF and APOLLO TYRES. Each set its password from the invite link and signed in. MRF sees its 62 trips and APOLLO TYRES its 1, with no money fields. The staff trips list, another customer's trip and invoices all return 403. Both land on /my-trips, and going to /trips sends them back. There is no sideways scroll at 1440 or 390.

## What was found and fixed
1. Trip page, Advances & payments: a long note on an advance row pushed the row wider than the card, so the "Paid" tag was cut off. The list is a CSS grid and the row had no `min-w-0`. Fixed by adding `min-w-0` to the row. This bug predates these PRs.
2. Trip page, Stages: trips imported from Excel have no stage events, so the panel showed only its heading. It now says "No stage history yet. Stages are recorded from the next status change; trips imported from Excel start with none."
3. Fuel page on a phone: the section tabs (Efficiency, Fuel records, Anomalies, Toll) ran 44 px past the screen. The tabs component already supports `scroll`; the Fuel page now turns it on. This bug also predates these PRs.

## Decisions
- These are screen-only fixes. No API, data or permission change.

## Questions for the lead
- `seed.ts client-customers` creates new customers "MRF" and "Apollo", but the real data already has MRF (CUST003, 62 trips) and APOLLO TYRES (CUST006). On live, the client logins should be attached to the existing customers. Should Apollo DC be created under APOLLO TYRES, rather than a new "Apollo"?

## Checkpoints
- 2026-12-18: web `tsc --noEmit` and eslint on the three changed files; browser re-check at 1440 and 390 px shows no sideways scroll on either page and the Stages message present.
