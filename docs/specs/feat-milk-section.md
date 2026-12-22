# Milk section (phase 1): the Fleet Intelligence pages inside SMS VMS

Branch `feat/milk-section`, on top of `main` (0152c10). Decided by Ram on 2026-12-22: the separate Fleet Intelligence demo for the Milk business (A/C containers for Hatsun and Elanadu, tankers for Shreeja) becomes a **Milk** section of this app, in the app's own look (shell, sidebar, cards, tables, KPI tiles, charts). Requirement IDs refer to Part B of the requirements document (AIF-*).

No change to sign-in, roles, permissions, the audit log, stored data, the API routes or packages. One shared rule changes on the server: `lib/clients.ts` now counts Milk as a main client, so new Milk trips are not 3PL (see "Milk beside MRF and Apollo").

## What changes
A "Milk" group in the sidebar with six pages, under `/milk`:
1. **Milk overview** (`/milk`): vehicles moving, idle or stopped, delayed trips, temperature and maintenance alerts, km and diesel today, on-time and loaded share, a table for Hatsun, Elanadu and Shreeja, 14-day trends (km, trips on time and late, diesel), and a "needs a look" list that links to the other pages.
2. **Live tracking** (`/milk/tracking`): the 47 milk vehicles on the app's map (MapLibre), a list with state filters and search, and a detail panel with the route, progress, speed, driver, last position and reefer temperature. The sample clock runs 60 times faster than real time so the trucks visibly move.
3. **Cold chain** (`/milk/cold-chain`): live temperature of every A/C container, the 5 °C limit with the 25-minute rule (a shorter rise is a "short rise", not an incident), 12-hour history per container, and the incident list with highest temperature, time above the limit, loaded or empty, and "Mark as seen" (AIF-TMP-01 to 05).
4. **Fuel & mileage** (`/milk/fuel`): loaded and empty km, full-to-full km per litre against target, cost per km, diesel spend, part refills carried forward, and entry checks: possible duplicate, above tank capacity, odometer backwards, odometer against GPS, low mileage (AIF-FUE-04, 05, 06).
5. **AI daily report** (`/milk/report`): the previous day, prepared at 08:00. Each finding shows "Confirmed from records" with its source records, "Suspected cause, not proven" in a separate box, a suggested action, and Approve or Dismiss. Approve and Dismiss are kept in this browser only and never change a record (AIF-RPT-01 to 06).
6. **Milk tankers** (`/milk/tankers`): time and milk at every loading point and the unloading place, odometer against GPS per trip, mileage against vehicle and route targets with reasons marked Confirmed or Suspected, and Tirupati against Bangalore–Krishnagiri (AIF-TNK).

Every page carries a **Sample data** badge and a note. The sample fleet is built in the browser from `apps/web/src/lib/milk/` (the rules engine and deterministic demo data ported from the POC, pure TypeScript, no dependencies). Registrations and driver names are made up.

Code:
- `lib/milk/`: ported rules (`engine`, `temperature`, `fuel`, `report`, `tankers`, `maintenance`, `drivers`, `telemetry`, `generate`, `routes`, `road-paths.json`), `access.ts` (who may see Milk), `clock.ts` (today's sample view), `decisions.ts` (Approve, Dismiss and "seen" kept in the browser).
- `components/milk/`: `milk-page` (access check, sample badge, loading state) and one component per page; `milk-map` (map layers).
- `components/shell/nav.ts`: `MILK_SECTION`, added to the admin, finance and Trip Desk menus, each item shown only when `canSeeMilk` is true; the longest address wins for page titles, and the overview is not "current" on the pages below it.

## Who sees it (access rule as built)
`canSeeMilk` in `lib/milk/access.ts`:
- **Tenant-scope logins that hold `finance.read`**: Tenant Admin and Finance Manager. No new permission key. `finance.read` was picked because it is held by exactly the tenant-wide logins the owner named (admin and finance), and by no desk, operations, fleet or client role. The vendor admin also holds it but has vendor scope, so it is excluded.
- **Trip Desk logins whose ticked clients include the Milk customer** (name "Milk", any case or spacing). The desk menu and `deskMayOpen` then allow `/milk/*`; other desks are still sent back to their trips.
- **A Trip Desk for Milk only** (`isMilkOnlyDesk`: every ticked client is Milk). Ram, 2026-12-22: "MRF and Apollo have common pages, but Milk is different". So this login gets the six Milk pages **instead of** Trips and Sheet: it lands on `/milk`, its sidebar shows only the Milk group, its phone tab bar shows Overview, Tracking, Cold chain and Fuel, and an address under `/trips` sends it back to `/milk`. A desk with Milk and another client (for example MRF) keeps Trips and Sheet and also gets Milk. The trip API is unchanged: this only decides which pages the login is offered.
- Nobody else: MRF, Apollo and Apollo DC desks, operations, fleet, vendor, driver and client logins get no menu entry, no search result, and the pages show the app's "No access" state if opened by address.

There is no server guard because there is no Milk API: the sample figures are generated in the browser and nothing is read from or written to MongoDB. When real feeds arrive and an API is added, it must repeat this rule on the server.

**Creating a Milk login locally:** run the client seed (`db:import`, which calls `ensureClientCustomers`; it adds MRF, Apollo, Apollo DC and Milk), or add a customer named "Milk" under Customers. Then Users & access > Add user > role Trip Desk > tick **Milk** (listed beside MRF, Apollo and Apollo DC). An admin or finance login needs nothing.

## Milk beside MRF and Apollo (client lists)
Ram, 2026-12-22: Milk "sits along with Apollo". `lib/clients.ts` now lists Milk after Apollo DC, so every client dropdown (Users & access, trip form, sheet, list filters) offers it with the main clients instead of under "3PL (external)". `CLIENTS` is also the rule for what counts as 3PL, so this changes three things on the server, all on purpose and all covered by `trip-desk-logins`:
1. A new trip for Milk is stored with `thirdParty: false` (like MRF and Apollo), whoever creates it; before, a Milk desk's trips were stored as 3PL.
2. A Milk desk sees Milk trips that are not 3PL. A Milk trip already saved as 3PL before this change would no longer show to a Milk desk (staff still see it, under 3PL). The local database imported from the real sheets has no Milk customer, so there are probably none; check live before merging (owner step below).
3. Typing "milk" as a new client on a desk login now means the main Milk client. If the Milk customer does not exist yet, the form says it is a main client that is not set up yet (the same as MRF and Apollo), so run the client seed first.

## Limits
- All figures are **sample data**. No reefer sensor, fuel card, GPS feed or Shreeja statement is connected. The Shreeja tankers have no reefer sensor, so they show none.
- Diesel entry by hand or Excel (AIF-FUE-01, 02), the 08:00 job, and real alerts are not built: the report is computed in the browser for the previous sample day.
- Approve, Dismiss and "seen" live in this browser (localStorage) and are lost on another device.
- The existing Demo data switch on the dashboard is a local setting of that page, so it is not shared. The Milk pages are always sample data and say so; there is no off switch.
- The loss-making vehicle or route finding (AIF-RPT-06) needs freight income and is shown as "coming in the next phase".
- Maps load their tiles from the same source as the rest of the app.

## Questions for the lead
Decided by Ram on 2026-12-22: who sees Milk (admin and finance common; Milk login like Apollo), demo data clearly labelled, phase 1 core pages first.

Judgement calls to confirm:
1. **Access test.** `finance.read` plus tenant scope for admin and finance, and "Milk ticked" for desks. Operations Head (`department_admin`) does not see Milk, because it has no finance permission. Say if it should.
2. **Milk is now a main client** (see "Milk beside MRF and Apollo"). Owner step before merging: on live, count trips with the Milk customer and `thirdParty: true`. If there are any and the Milk desk should see them, set them to `thirdParty: false` (or say so and they stay under 3PL). The integration tests that used Milk as the example 3PL client now use another 3PL customer, and a new test pins Milk as a main client.
6. **A Milk-only desk has no Trips or Sheet.** If Milk trips should still be entered by that login in the shared trip pages, say so; it is a one-line change in `isMilkOnlyDesk` callers.
3. **No new permission key.** If Milk later needs its own (for example to let a fleet manager in), add `milk.read` to tenant_admin, finance_manager and trip_desk (gated by the Milk customer for desks).
4. **Sample clock fixed at 10:30 IST** of the current day, so the report ("yesterday") and temperatures are stable; only the tracking page's clock moves.
5. **Not ported on purpose:** the POC's own settings page, role preview, Excel upload checkers, reconciliation, profitability, maintenance, reports and driver pages (phase 2), and its unconfirmed Elanadu tankers.

## Checks
- [x] Type check (`tsc`, 0 errors) and lint (0 errors on the changed files)
- [x] Unit: 177 tests pass. Milk ones: the 5 °C / 25-minute rule (20 min is a short rise, 25 min an incident, exactly 5.0 is not above, empty legs, ongoing), the fleet of 47, determinism, diesel checks (duplicate, over capacity, odometer backwards), part refills carried forward, the report (facts apart from suspected causes, evidence on every finding, building it changes no record), tankers (milk adds up, odometer against GPS, road sections, reasons), who sees Milk per role, a Milk-only desk, the menu per role, desk access to `/milk`, page titles, Milk in the client list
- [x] Integration (local, in-memory MongoDB): `trip-desk-logins` 53 pass and `client-logins` pass, including the new "Milk is a main client" test. Whole integration project: 297 of 302 pass; the 5 that failed were timing tests in `phase2-signin`, `phase5-zip` and `phase6-imports` on a loaded laptop, and all three files pass when run alone. CI runs the full suites.
- [x] Browser, local dev server and local database only, at 1440 and 390 px: all six Milk pages as a Milk desk, the admin and the finance login show "Sample data", 0 page errors, no sideways scroll (wide tables and chip rows scroll inside their own box on phones), the map draws with the Map / Satellite switch. The MRF desk opening any `/milk` address is sent back to its trips. A Milk-only desk lands on `/milk`, has only the Milk group (phone tabs Overview, Tracking, Cold chain, Fuel) and is sent back to `/milk` from `/trips`. Users & access > Add user > Trip Desk lists Milk after MRF, Apollo and Apollo DC, above "3PL (external)".
- Not checked: a real phone, the production build (CI), the live database.

## Review answers (checkpoint, frontend-standards-reviewer)
No must-fix. Judgement items:
1. Money on the fuel page is formatted from generated numbers, not API decimal strings, so `formatMoney` (string input) does not fit; switch when real server figures arrive.
2. Fixed: the tracking details panel takes focus when a vehicle is picked and closes with Escape.
3. Approve / Dismiss are not behind a permission because they only write this browser's storage; a server write later needs a permission and `useCan`.
4. The 2-second sample clock is fine for 47 vehicles; pause it when the tab is hidden if the fleet grows.
5. Milk is a top-level menu group for admin and finance, as the spec asks; say if it should fold under "More".

## Phase 2 (next)
Reconciliation of the client statements against GPS km; routes and targets (route-wise km per litre, standard hours); reports and Excel downloads; the driver page (attendance, scores, advances); maintenance and documents page; profit by vehicle and route (needs freight income); diesel entry by hand and Excel upload with same-day error notice; real data and sensors replacing the sample data; Milk API with the same access rule; the report job at 08:00 and saving Approve and Dismiss on the server.

## Checkpoints
- Checkpoint: PASS 806fd3a 2026-12-22 frontend-standards-reviewer (0 must-fix; 1 judgement fixed)
