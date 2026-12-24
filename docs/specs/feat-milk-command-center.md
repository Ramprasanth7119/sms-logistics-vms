# Milk Command Center for the Milk login

Branch `feat/milk-command-center`, on top of PR #36 (Milk as a client beside MRF and Apollo).

## What

The earlier Milk pages (removed in `a6c6be2`) are back, with a Command Center as the front page at `/milk`:

- headline figures (vehicles, moving, idle, delayed, temperature and maintenance alerts, km and diesel today)
- live map of the tankers and A/C containers, with counts by state and a status line for the picked vehicle
- "Needs attention" list of critical and warning alerts
- cold chain (warmest reefers first) and fuel (30-day diesel, km per litre, entries to check, 14-day chart)
- clients table and 14-day trends

The rest of the Fleet Intelligence pages are here too, in two menu groups:

| Group | Page | Address |
| --- | --- | --- |
| Milk | Command Center, Live tracking, Cold chain, Fuel and mileage, Tankers | `/milk`, `/milk/tracking`, `/milk/cold-chain`, `/milk/fuel`, `/milk/tankers` |
| Milk | Alerts (filters, acknowledge) | `/milk/alerts` |
| Milk | Milk trips and route performance | `/milk/trips` |
| Milk | Fleet, Drivers (scorecard, attendance, driver view), Maintenance | `/milk/fleet`, `/milk/drivers`, `/milk/maintenance` |
| Milk analysis | Daily report, AI intelligence (rules, no language model) | `/milk/report`, `/milk/intelligence` |
| Milk analysis | Milk reports (Excel download) | `/milk/reports` |
| Milk analysis | Profitability (**money**), Reconciliation (**money**) | `/milk/profitability`, `/milk/reconciliation` |
| Milk analysis | Rules and targets (read only) | `/milk/settings` |

The demo clock runs 60 times faster than real time and starts again after 8 demo hours, so a screen left on keeps showing moving vehicles.

## Who sees what

| Login | Milk pages | Trips and Sheet | Lands on |
| --- | --- | --- | --- |
| Tenant Admin | All, including Profitability and Reconciliation | As before | As before |
| Trip Desk with Milk ticked | All except Profitability and Reconciliation | Yes, as before (its clients only, no amounts) | Command Center |
| Trip Desk without Milk | No, sent to its trips | As before | Trips |
| Finance, Operations and all other roles | No, sent to their own home | As before | As before |

**Money pages (for the lead to review).** Profitability and Reconciliation are for the Tenant Admin only: hidden from the desk's menu and search, the desk is sent home from their addresses, and the page itself refuses (`canSeeMilkMoney`). The profit table in Milk reports and the assumed freight rates on Rules and targets are also admin only. The Milk desk still sees demo diesel cost and maintenance cost (Fuel, Maintenance, Milk reports).

This is screen visibility only. No API route, permission, role or the desk route allowlist (`server/modules/auth/desk-routes.ts`) changed; the Milk pages call no API.

## Demo data

Every figure on the Milk pages is generated in the browser from the Fleet Intelligence proof-of-concept data (vehicle numbers and driver names are made up). Each Milk page carries a "Demo data" badge and note. Nothing is read from or saved to the server. The Milk trips on Trips and Sheet are the real records and are not connected to these figures.

## Excel on the Milk pages

The freight sheet (Profitability) and the billing statement (Reconciliation) are read in the browser and are not uploaded or saved. Alert acknowledgements, report decisions and billing reviews are kept in this browser only.

## In the proof of concept but not ported

Data entry (diesel entries and their Excel import, maintenance records, expenses, attendance marking, document renewal, odometer and trip confirmations, editing route times, mileage targets and places), the cold-chain breach response (calling and messaging the driver), "Simulate alert", the scenario and clock-speed switches, print to PDF, the role preview and the roadmap page.

## Excel import for the Milk desk

Not in this branch. It comes with PR #34 (`feat/trip-desk-import`), which gives every Trip Desk an Excel import for its own clients. Merging both needs a small conflict fix in `components/shell/nav.ts`: keep `/imports` from #34 in `DESK_NAV` and in `deskMayOpen`, and add it to the expected menus in `nav.test.ts`.

## Checks

- `npx tsc --noEmit -p .`: two errors about a missing `features` property in the users page and service. They come from the shared `node_modules` junction (package types of another branch); neither file is changed here.
- `npx eslint src`: no errors; three warnings in files not changed here.
- `npx vitest run --project unit`: 27 files, 184 tests passed.
- Not run: browser check at 1440 and 390 px, light and dark.

## For the lead to decide

1. Who sees Milk: admin and the Milk desk only, money pages admin only. Finance no longer does (the first version of the section showed it).
2. Whether demo data may be shown on the live app to the Milk login, and until when.
3. Order of merging #36, this branch and #34.
