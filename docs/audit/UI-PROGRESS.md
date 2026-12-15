# UI migration progress: Warm bento design system

Date: 2026-12-14. Spec: `~/Desktop/logistics/vms-design-system/DESIGN-SYSTEM.md` (section 6 gives the order).
Component inventory: `docs/audit/UI-COMPONENTS.md`. Nothing is committed; everything is on `main` in the
working tree, alongside the earlier uncommitted audit fix-plan work.

## Status

Every screen of `apps/web` is restyled, in light and dark. The change is styling only: no route, data,
API, permission or navigation change.

| Step | What | State |
| --- | --- | --- |
| 0 | Tokens, Urbanist font, radii, dark tokens (`styles/theme.css`, `app/globals.css`, `app/layout.tsx`) | Done |
| 1 | Appearance setting cut to Theme + Density (`lib/appearance.ts`, settings/appearance) | Done |
| 2 | Primitives (`components/ui/*`: button, input, textarea, select, dialog, sheet, menus, tooltip, switch, checkbox, toaster, command) | Done |
| 3 | Shared components (`components/common/*`: page, status, tabs, kpi, field, form-dialog, sheet-form, search-select, brand, print) | Done |
| 4 | Shell (sidebar, top bar, bottom nav, global search, sync indicator, notification bell, driver portal header) | Done |
| 5 | Charts (line, stacked bar, donut) | Done |
| 6 | Pages, in five parallel batches: dashboards and analytics; board, advances, fuel, driver account; trips, tracking, geofences, alerts; fleet, master data, maintenance, imports, sync, audit; finance, billing, rates, reports, admin, settings, sign-in | Done |
| 7 | Dark pass, contrast check, print check | Done |

## Evidence

- Typecheck: `npx tsc --noEmit -p .` in `apps/web` reports 0 errors.
- Lint: `npx eslint src` exits 0.
- Unit tests: `npx vitest run` passed 157 of 157 tests in three of four runs. In the first run one test
  failed and the output did not name it; the next three full runs were clean. The suite covers server
  code that this work did not touch.
- Screenshots: `docs/audit/baseline-ui/before/` and `docs/audit/baseline-ui/after/`, 48 each.
  - Admin: dashboard, board, trips, advances, vehicles, billing, fuel, finance, reports, drivers and
    settings/appearance, at 1440 and 390 wide, light and dark.
  - Driver: `/account` at 1440 and 390, light and dark.
  - Each page batch also checked its own screens and at least one dialog or sheet (Request advance, Create
    trip, Edit vehicle, Record payment, the sign-in page).
- Contrast: every text and fill token pair used for status pills, muted text, brand text, primary buttons
  and the active nav item is at least 4.5:1 in both themes. Light-mode green status text was darkened from
  `#2f7a33` to `#2c7330` (4.4 to 4.85:1 on the canvas).
- Print: the board printed to PDF with the app in dark mode comes out on white with light tones; the print
  rules and the `.vms-report-*` classes are unchanged.

## Fixes found during the run

- Dark popups had the same colour as inset tiles (`#242121`), so segmented controls and inset boxes vanished
  inside dark dialogs. Popups now use the card colour with a 1 px edge.
- `Panel` kept its padding from 640 px up even when a page asked for none, so list rows sat 24 px in from
  their card titles. The padding moved to `.vms-panel-body`, which `p-0` clears at every width.
- `text-status-*-text` classes were used in several files but never defined, so that text showed in the
  default colour. They are now defined.
- `SignedMoney` switched to Inter, so the Profit figure in summary strips looked larger than its neighbours.
  It now inherits the font from where it is placed.
- The `inverted` brand mark was hard-coded white and disappeared on the dark-mode sign-in panel.
- Page header actions wrapped under a long description; the KPI strip showed one column on phones (now two).
- Page search boxes were a mix of rectangles and pills; they are all pills now (warm on the page, inset
  inside a card).

## Decisions made on the owner's behalf

- The accent picker (eight accents), sidebar style and effects settings are gone; the design system has one
  look. The saved `vms.appearance` value is still read for density, so nobody's storage needs a reset.
- Toasts stay at the top right rather than the spec's bottom right; on phones they already show full width
  at the top.
- Urbanist is loaded through `next/font/google` rather than local font files.
- Controls follow the spec's sizes (40 px buttons, 44 px inputs), so forms and rows are a little taller.
- Table header bands are full-width bands, not rounded pills: rounded cells do not work with the collapsed
  borders the row rules rely on.
- Trip rows, the selected driver and open driver queries show a 4 px left marker instead of a whole-row
  colour wash; open alerts show a bolder title instead of a pale red row.
- On the dashboard, the title "Fleet Intelligence" and the existing card layout were kept. The recipe's
  map, health gauges, top lanes and extra round actions were not built, because they need new data or new
  behaviour.
- Wording that changed to match the spec: "Unable to load" became "Couldn't load", "Retry" became "Try
  again", "Filters" became "More filters" on the dashboard, and "SAMPLE DATA —" became "Sample data:" on
  reports. No test or script looks for the old words. "TAX INVOICE" stays in capitals because the e2e test
  and the legal heading need it.

## Not done or not seen

- The finance dashboard (`/finance-dashboard`) needs the finance role; there is no finance login on the
  local database, so it was checked by typecheck and reading only.
- The alert detail sheet, the rule editor, the trip history export dialog and a trip with live GPS were not
  opened in a browser: the local database has no trips in transit and no vehicle positions.
- The "Excel in your sheet formats" card at the top of `/reports` was not restyled.
- In the driver table on analytics, the "—" in the On time column is full ink, not grey.
- Leftover unused primitives (`ui/badge`, `ui/card`, `ui/table` and others) were left as they are.

## Fleet overview dashboard (2026-12-14, after the migration above)

The owner asked for the app's `/dashboard` and sidebar to look like the showcase's Fleet dashboard, on real
data, and allowed changing the local data to get there. This replaces the dashboard decision above.

- `/dashboard` is now **Fleet overview** (`components/dashboard/fleet-overview.tsx`), built from the
  showcase kit (`components/ds/*`, `app/design-system/ds.css` inside a `.ds ds-app` wrapper). One request,
  `GET /dashboard/overview` (`server/modules/dashboard/overview.service.ts`, needs `trip.read` and
  `vehicle.read`), refreshed every 60 seconds.
- Cards and their data:
  - **Monthly trips:** completed trips for the last six full months, with this month's count, pace and
    km in the tiles.
  - **Where trucks went:** the top three lanes this month.
  - **Live tracking:** a running, arrived or dispatched truck. It shows the route on a dot map of Tamil
    Nadu, the live position, km left, driving time today, payload, papers and the next service, and fuel
    mileage. Mileage needs `fuel.read`, papers `document.read`, and service `maintenance.read`.
  - **Trucks right now:** the daily board, most urgent first, with each driver's requested advance
    (`advance.read`).
  - **Revenue:** posted income month to date against the same days of last month (`finance.read`).
    Without finance access the card is hidden and the board takes the full row.
- The old dashboard moved to `/dashboard/details` ("detailed figures"), linked from the header.
- Sidebar: showcase rail style, with text items and a white pill on the active page.
- `/trips?new=1` opens the quick create form (the header's "Create trip").
- Decisions made on the owner's behalf:
  - the stock truck photo became the route map;
  - "Vehicle health" became "Papers and service", because there is no engine-health data;
  - the revenue target became pace against last month, because there is no target in the data;
  - "Pay advance" links to `/advances` rather than paying inline.
- Local data: `vms_dev` was seeded with demo trips from June, live positions, papers and service plans
  (script and backup kept outside the repo). Production data was not touched.

## Analytics charts and report pictures (2026-12-14)

The owner asked for modern, interactive, animated charts on "Fleet & financial analytics" and on Reports,
in place of plain bar charts.

- `/analytics` is now `components/analytics/analytics-screen.tsx`, a 12-column bento in the `.ds ds-app`
  wrapper. Styles: `components/analytics/analytics.css` (scoped under `.ds`, dark mode follows the tokens).
  One request, `GET /analytics`, as before. Period (30 days, 90 days, 6 months, this FY) and fleet filters.
- Charts, each in its own file under `components/analytics/`:
  - **Money in, money out** (`money-ribbon.tsx`): revenue above the zero line, expenses below, profit
    as a line; the running month is hatched and dashed. Hover or focus shows the month.
  - **Where every ₹100 goes** (`rupee-grid.tsx`): replaces the waterfall; 100 squares, costs in ink
    shades and profit in orange, linked to the list. Keeps `data-testid="profit-waterfall"`.
  - **Lanes and what they keep** (`lane-map.tsx`): the busiest lanes drawn on the Tamil Nadu dot map,
    thickness by trips, colour by margin, trucks moving on the top five. Keeps `route-matrix`.
  - **When trucks leave** (`departure-clock.tsx`): a 24-hour clock of completed-trip start times, with
    every day / weekdays / weekend.
  - **Running efficiency** (`efficiency.tsx`): one line that switches between cost per km, mileage and
    on-time, replacing three bar charts.
  - **Fleet utilisation** (`util-calendar.tsx`): one square per day.
  - **Who drives well** (`driver-quadrant.tsx`): on-time against safety events, size by trips, with the
    top five beside it. Keeps `driver-ranking`.
  - **Which trucks earn** (`profit-lollipop.tsx`): best trucks, weakest trucks and fleets.
  - **Fuel anomalies** and **Workshop spend** (`small-charts.tsx`).
- API: `GET /analytics` gained `departures` (completed trips by weekday and hour, tenant time zone) and
  route end coordinates (`fromAt`, `toAt`); `routeEnds` in `server/modules/reports/shared.ts` returns them.
- Reports: `components/reports/report-picture.tsx` draws one chart above the table from the report's own
  rows: bunk shares (daily fuel by bunk), toll by route, fleet profit, trips by day with late arrivals,
  the driver quadrant, diesel spend by day, a treemap of categories (or of parties when there is one
  category), every truck as a dot by margin, and a 120-day expiry runway. Hidden reports get no picture.
- Motion: every chart draws in once as it scrolls into view; with reduced motion everything is drawn at
  once and the trucks on the lane map stand still.
- Kept on purpose: the small line above each card title (the ds kit's card pattern; it carries the
  period and counts).
- Local data: `vms_dev` was given lateness, safety alerts, fuel events and workshop, tyre and toll
  entries so every chart has something to show (script kept outside the repo, undone with `CLEAR=1`).

## Report filters and the dashboard Revenue card (2026-12-15)

- **Report filters** (`components/reports/filter-bar.tsx`): one row under the report title. The period is
  a button ("Last 30 days · 16 Nov – 15 Dec 2026") that opens quick periods (today, yesterday, 7, 30 and
  90 days, this month, last month) beside exact From and To dates. Every other filter (vendor, vehicle,
  driver, customer, status, bunk, category) is in a side panel opened by "Filters", which shows how many
  are in use. Each filter in use is a chip that clears it; "Clear all" keeps the period. Filters still
  live in the address bar, so links and the e2e flows keep working. GPS history marks the Filters button
  and says "Choose a vehicle under Filters" until a vehicle is picked.
- The vehicle and driver chips, and the printed header, name the choice from the pickers' own data
  (before, the print header said "Selected" for a vehicle).
- **Excel sheets**: the "Excel in your sheet formats" panel is now a header button with the dates and the
  three sheets under it (`SheetExportsMenu` in `components/operations/sheet-exports.tsx`; the old panel
  had no other user and was removed).
- `components/ui/popover.tsx` now sits on layer 80 (was 50), so a picker opened inside a side panel
  (layer 70) shows above it.
- **Revenue card** (`components/dashboard/revenue-more.tsx`): under the figure, "Day by day against
  <last month>" (running income this month against last month, hover for any day) and "Where <month>'s
  money went, of every ₹100" (posted expenses so far by category, the four biggest and the rest, and what
  was kept). Data: `GET /dashboard/overview` gained `finance.pace` and `finance.spent` (same finance
  permission as the card).

## Dashboard bento on laptop screens (2026-12-15)

- The app dashboard now lays out by the width the page really has (a CSS container query on
  `.ds.ds-app`), not by the window. From 980 px of content width it is the design-system bento: three
  columns on two shared rows, "Monthly trips | Where trucks went | Trucks right now" over
  "Live tracking | Revenue". Before, anything under a 1640 px window fell to one column and only two
  cards were in view. Narrower screens keep the old stacked layout.
- Cards carry `data-area` (trips, lanes, track, board, revenue) and the CSS places them; the board
  runs down the whole right column when the user has no finance access.
- In the bento: denser cards, the trip and distance figures sit under the chart (beside it again from
  1400 px), the board shows three trucks ("View all" opens the rest; all five when it has the whole
  column), and the KPI figures shrink to their tile.
- "Where trucks went" now shows four lanes (API `$limit` 4) and a line with the trips on other lanes.
- Live tracking stretches its tiles to the row (the mileage bars take the extra height), so a taller
  Revenue card no longer leaves a blank band at its foot.
- The side menu has no scrollbar now: `RailScroll` in `components/shell/sidebar.tsx` marks which edge
  hides more items and that edge fades out (`.vms-rail-scroll` in `app/globals.css`).
- Top bar fits from 390 to 1440+: the search field can shrink, below 1024 it is the round search button
  (opens the full-width field), and the account name and the "Up to date" text show from 1280 up
  (`components/shell/topbar.tsx`, `global-search.tsx`, `sync-indicator.tsx`).
- Bento redone to match the design-system board exactly (2026-12-15, later): two columns that grow on
  their own, left "Monthly trips | Where trucks went" over "Live tracking", right "Trucks right now"
  over "Revenue"; whichever column is shorter stretches its last card, so both end on one line. The
  trip figures sit beside the chart, the board shows two trucks (all five without finance access), the
  lanes card shows the top two lanes (API `$limit` 2) plus the trips on other lanes, and Revenue in
  the bento keeps the spend split but not the day-by-day chart (that stays in the stacked layouts).
- Live tracking keeps its natural height in the bento (as on the design): the right column was taller,
  so in the bento the Revenue spend split is one wrapped legend under the bar ("Fuel ₹36 · Toll ₹6 …",
  full names and amounts on hover) instead of the six-row list, and the board rows are tighter. The
  columns now end within a few pixels of each other at 1288, 1380, 1440 and 1920.
- Revenue card now matches the design-system card exactly (its own finance mark, the dark bar at 66%,
  "On track"/"Behind <month>", the figure with its % set high, "Advances: … paid, N requested"). The
  "Where every ₹100 went" split moved into an info tooltip beside the title (hover, focus or tap); the
  day-by-day pace chart was removed from the card. In the bento the board takes the column's spare
  height and shows a third, fourth or fifth truck for each whole row that fits (two minimum); without
  finance access the board fills the whole column. Long statuses wrap so a registration is never cut.
