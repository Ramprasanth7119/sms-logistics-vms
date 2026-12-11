> **Historical log (Oct 2026).** Kept for the reasoning and the per-feature notes. The "Still to do" lists and the Demo Data sections are OUT OF DATE (everything was ported; Demo Data was removed). Current state: see CLAUDE.md at the repo root.

# Handoff: VMS platform → standalone Next.js + MongoDB

**Date:** 2026-10-08
**Status:** paused at the user's request (to limit token use). Nothing is running. Wait for the user's command before resuming.

> **Live tracking & Geofencing demo simulation (2026-10-09, on request):** `modules/tracking/demo.ts`, `GET/POST /gps/demo` (`seed` / `start` / `stop` / `clear`; POST needs `device.manage` + `geofence.manage`, tenant scope).
> - **Vehicles:** seven existing vehicles get a demo GPS device (`DEMO-SIM-1…7`, provider mockgps, on the "Demo simulation" GPS account). Their positions go through the real pipeline (`telemetryProcessor`), so events and alerts are computed by the engine, not inserted.
> - **Geofences:** three, named "… (demo)": the plant depot (dwell 45 min), Salem FDC and a restricted no-entry polygon. Their coordinates are approximate.
> - **Scenarios:** moving, stationary (idle), inside (dwell, alert acknowledged), exited, restricted entry (critical alert, open), offline (3 h silent), completed (stale).
> - **Safety:**
>   - Skips vehicles with a real tracker, and vehicles on a trip with mapped stops.
>   - Sends no fuel level or odometer.
>   - Loading again replaces the demo positions instead of adding to them.
>   - `clear` deletes everything the demo created: devices (soft delete, audited), geofences, positions, states, events, alerts and their deliveries, and the GPS account.
> - **UI:** the tracking page shows a "Demo simulation" bar (Load / on-off / Reload / Remove), a "Simulated" tag on each demo vehicle, an "In geofence" filter and an open-alerts count.
> - **Movement:** while on, `GET /gps/demo` and `GET /gps/live` advance it, at most every 10 s. There is no background timer.
> - **Check:** `scripts/tracking-demo-check.ts` runs on a throwaway `_demo` database.

> **Structure, Excel imports and sync (2026-10-09, on request):** the audit, design and module status are in `docs/mrf-data-audit.md` (§10).
> - **Modules 1–5 done:**
>   - Navigation regrouped; `/legacy` removed.
>   - Import batches with fingerprint, saved mappings and provenance (`importKeys`, `importSnapshot`, `importBatchId`).
>   - Matching by LR → Shipment → date + vehicle + destination, with outcomes changed / conflict / review.
>   - Batch undo and a Status & history view.
>   - Lane costs counted once; trip advance per lane on the rate card; Toll tab on Fuel & toll.
> - **Modules 6 (connector) and 7 (historical files)** wait for MRF's storage access and the files.
> - **Needs a dev-server restart** (contracts changed).

> **Advances: settlement, recovery, driver account (2026-10-09, on request):**
> - **Kept:** the existing request → pay (UTR) → reject/cancel workflow. A paid advance stays one driver expense posting.
> - **Settlements** (`advance_settlements`):
>   - The driver or office submits "spent on …"; accounts (`advance.pay`) approve or reject it, and accounts' own entries are approved at once.
>   - Accounts record **recoveries**. Cash / bank / UPI returns post a **negative driver expense** (source `advance`, sourceId = settlement id, same trip and vehicle). A salary deduction posts nothing.
>   - Outstanding = amount − approved settlements − recoveries. Submitted and approved entries together can't exceed the amount. All of this runs in `tx()`, takes the advance's version first, and refuses duplicates within 10 minutes.
> - **Settings:** a per-type `settle` switch (default on except Food and Salary) and `settleFrom` (default 2026-10-09; imported history before it counts as untracked), in Advances → Limits (`GET/PUT /advances/settings`).
> - **Driver's side** (`advance.own`, Driver role):
>   - `/account/advances*`: overview, list, detail, acknowledge, query, submit a settlement. Always filtered to the signed-in driver.
>   - Page `/account` in route group `(account)`: own layout, no admin navigation. Drivers are redirected there from `/dashboard`. Office preview at `/account?driver=<id>` (read-only).
>   - In-app notifications go to the driver's inbox when they have a sign-in. Sign-in is unchanged: phone OTP, so it doesn't work on Vercel until there's an SMS provider; the user said a prototype is fine.
> - **Office:**
>   - Outstanding tile and filter, a "To review" banner and filter, and a detail sheet with balance, settlements, query reply and audit history.
>   - The request form has a trip picker, a review step, and "already paid — record payment now" for accounts (`payment` on `POST /advances`).
> - **Grant policy:** `advance.own` counts as held by anyone with `advance.read`, so vendor admins can still grant the Driver role.
> - **Checks:**
>   - api-smoke: 190 checks pass.
>   - Web vitest: 37 pass.
>   - Package tests pass.
>   - A browser walkthrough on a throwaway DB (`sms_vms_ui`, dropped afterwards) was run at 1440 and 390 px.
> - **Needs a dev-server restart** (contracts and permissions changed).

> **Vercel, reports, tracking (2026-10-09, later):**
> - **Vercel deployment:**
>   - Import with **Root Directory `apps/web`** as a single Next.js project; ignore the multi-service suggestion (`apps/api` is retired).
>   - `apps/web/vercel.json` builds through turbo from the repo root (`--env-mode=loose`) and runs a daily cron to `/api/v1/internal/cron/all`. The old static-export `vercel.json` at the root was removed.
>   - The cron accepts `GET` with `Authorization: Bearer CRON_SECRET` (Vercel) as well as `POST` with `x-cron-secret`.
>   - The API route has `maxDuration = 60`.
>   - `SMS_PROVIDER` now accepts `none`, the production default: text-message sign-in is switched off with a clear message. Before this, production refused to start because `log` was the only provider.
>   - Upload limits for Vercel's 4.5 MB request cap: Excel imports 3 MB, documents 4 MB.
>   - `apps/web/.env.example` is complete; `npm run env:init` (in apps/web) creates `.env.local` with generated keys.
> - **Reports:**
>   - Two new reports at the top, group "Daily":
>     - `fuel_by_bunk`: one day by default; a heading row per bunk with subtotals (`_kind: "group"` rows); a station filter fed by `GET /fuel/stations`; a per-bunk message to copy or send on WhatsApp; a "Show sample" button with 12 example fills built in the browser only.
>     - `toll`: per trip, the recorded toll entry if any, else an estimate (`reports/toll-estimate.ts`: place coordinates, road km = map distance × 1.25, NHAI base rate × 2.05, 85 % tolled, one plaza per 60 km). The vehicle class comes from the `category` filter.
>   - 11 rarely used reports are `hidden` (still reachable by link); the dashboard's links point to listed reports.
> - **Live tracking and Geofences** are in the Operations section. The status filters are one legend line over the map, with marker colours.
> - **Checks:**
>   - Smoke: 129 checks.
>   - E2E: 4 tests.
>   - The turbo build (as on Vercel) passes.
> - **Admin password change requested:** the chosen password was refused by the password rule (it contains the email name "admin"); not changed, pending the user's choice.

> **Excel import wizard, documents status, replacement driver, audit (2026-10-09):**
> - **Import wizard** at `/imports`, renamed "Data import & documents". Tabs: Import Excel | Import history | Vehicle & driver documents.
>   - **Routes:**
>     - `POST /imports/inspect`: sheets, header row, columns, samples, suggested type and mapping.
>     - `POST /imports/run` with `mode: validate | commit`; commit needs `confirm: true`.
>     - `POST /imports/report`: an xlsx of the rows to fix.
>   - **The file:** never stored; the browser resends it at each step.
>   - **Datasets:** bookings, indents and trucks reuse `importSheets`; the mapping renames columns to the importer's header keys (`remap`). Fuel and expenses go row by row through `fuelService` and `financeService`. Rates keep their fixed layout.
>   - **Retries:** fuel rows get a stable UUIDv8 id; expenses use the `import_keys` collection; so retries never duplicate.
>   - **Logging:** every commit is logged in `import_runs` (status success, partial or failed, plus user, counts and message) and audited.
>   - **Files:** `.xls` is refused with "Save As .xlsx" advice. Formulas are never run (the last calculated value is used). 5 MB / 5,000 rows.
>   - **Code:** `modules/imports/wizard.ts`, pure helpers in `sheet-tools.ts` (unit-tested), types in `packages/contracts/src/data-import.ts`, UI in `components/imports/import-wizard.tsx`.
>   - **Fix:** the import history now shows who imported (`sys("users")`; it was always blank).
> - **Vehicle documents:**
>   - `documentAlerts.missing` counts required types not on file; stats add `vehiclesMissing` and `vehiclesNeedingAttention`; the `docs` filter adds `missing` and `attention`. The offline model computes the same.
>   - The list's Documents column shows Complete, Expiring (n), Missing (n) or Expired (n), linking to Vehicle 360 → Documents & compliance. Before this it said "OK" when nothing was uploaded.
> - **Vehicle 360 tabs:** Overview, Drivers & assignments, Trips, Fuel, Expenses & revenue, Maintenance, Documents & compliance, Performance (new; finance.read; same endpoints as the dashboard), GPS & devices, Alerts.
> - **Replacement driver:**
>   - The board's Load dialog has a "Driver for this trip" field (default driver preselected); `boardLoadRequest.driverId`.
>   - `assignTx` refuses a replacement who is on another trip under way (409). The default driver stays unchanged.
> - **Layout audit** (390, 768 and 1440 px, 14 pages; script `scratchpad/walk/audit.cjs`) is clean after these shared fixes:
>   - scroll boxes are `position: relative` (sr-only labels escaped them and widened the page; the board at 768 px was 254 px too wide);
>   - phone edge-to-edge strips use `-mx-3` (pages are padded `px-3`);
>   - grid lists with truncated text use `grid-cols-1`;
>   - the sync label is hidden below `lg`.
> - **Tests:**
>   - Smoke: 120 checks. It now pins `referenceDate: "2026-10-08"` (`ExcelImportOptions.referenceDate`), because on later days the sheets' trips are no longer "in transit".
>   - Vitest: 37 tests, including new sheet-tools tests. The 5 offline sync tests failed since the migration (relative API URL); fixed via `env` in `vitest.config.mts`.
>   - New `e2e/mrf.spec.ts`: 4 tests, read-only against the real data. Run with `E2E_EMAIL=… E2E_PASSWORD=… E2E_CHROME="C:/Program Files/Google/Chrome/Application/chrome.exe" npx playwright test`. The old demo-account specs run only with `E2E_DEMO=1`.
>   - `next build` passes (with `NODE_OPTIONS=--max-old-space-size=6144`).
>   - Lint: 0 errors.

> **Fleet intelligence dashboard (2026-10-09, replaces the old dashboard):**
> - **API, aggregation only, no new collections** (`modules/dashboard`):
>   - `GET /dashboard/money` (finance.read): KPIs with the previous period, daily series, expense breakdown (Misc split by description), per-vehicle performance, toll, route and category filter options.
>   - `GET /dashboard/fleet` (trip.read + vehicle.read): utilization per day, trip buckets, delayed trips (null without ETAs), five active trips, fuel, maintenance and document health per vehicle, six activity items.
>   - Both take `from`, `to`, `vendorId`, `vehicleId`, `driverId`, `route` and `category`; `category` narrows expenses only.
>   - Live board status and attention items still come from `GET /dashboard/operations`.
> - **Real data only:**
>   - Cost/km and km/L are null until trips have km or odometer readings, or fills have odometers.
>   - Delays are null until trips have expected arrival times.
>   - Toll appears only once toll entries exist.
> - **UI** (`components/dashboard/*`, `app/(app)/dashboard/page.tsx`):
>   - Filters live in the URL: period presets including FY and custom, plus a drawer for vehicle, driver, route and category, shown as chips.
>   - KPI strip with count-up, sparklines and change against the previous period.
>   - Revenue vs expenses chart (daily, weekly or monthly).
>   - Live fleet gauge and segmented bar.
>   - Vehicle performance bars with a scorecard, linking to Vehicle 360.
>   - Trip operations, expense bars, fuel, maintenance and compliance, attention, activity, and a sortable ranking.
>   - Each section loads and fails on its own.
>   - Styles: `.dash-hero`, `.dash-quiet` and `.dash-kpi` in `theme.css`, with reduced-motion support.
> - **Checks:** the smoke test now has 93 checks, all passing. The new ones:
>   - totals equal the posted finance entries;
>   - a posted toll shows in expenses, the toll section and the category filter;
>   - the vehicle filter works;
>   - fuel fills are counted;
>   - trip buckets are correct;
>   - an end date before the start is refused.
> - **Fix:** `vehicles.service.ts` filters typed `Filter<Doc>` (string ids), which cleared a type error.

> **Vehicles page simplified (2026-10-08, on request):**
> - **List page:** one line of counts (Vehicles · On trip · Assigned · Available · Maintenance · Docs expired) replaces the big tiles. The toolbar is search, Status (All / On trip / Assigned / Available / Maintenance / Inactive), a "More filters" panel (vendor, branch, type, driver, documents, GPS) and the view toggle.
> - **Cards** show only the registration, type, status, default driver, "Trip driver" (when the trip's driver is someone else), KM, the current trip (LR or code), and Docs / GPS / Fuel indicators. A ⋯ menu offers View / Edit / Assign driver / Create trip.
> - **Table columns:** Vehicle | Status | Driver | Current trip | KM | Documents | ⋯.
> - **API (read-only additions):** `GET /vehicles` items carry `currentTrip {code, lrNumber, status, driver}`, picked by the same rule as the board. New query values: `status=on_trip`, `driver=with|without`, `docs=expired|expiring|ok`, `gps=yes|no`. Search also matches the default driver's name and the vehicle type.
> - **Vehicle 360:** `?action=edit|assign|load` opens that dialog once, then is removed from the URL. The header says "Default driver". "Right now" labels the trip's driver "Trip driver" and shows the default driver when the two differ.
> - **Checks:** the smoke test now runs 81 checks, all passing, including vehicle → default driver → change driver → trip → Vehicle 360. The browser walkthrough is `scratchpad/walk/fleet.cjs` (session 3211f4eb).

> **Done 2026-10-08, after P2:**
> - **Advance limits screen:** a "Limits" button on `/advances` (needs `tenant.settings.update`) opens `AdvanceLimitsSheet`.
>   - The contract is now `z.partialRecord`: Zod 4's `z.record(z.enum)` required every type, which refused saving just one.
> - **Driver bank details:** a "Bank account" panel on the driver profile, using `GET /drivers/:id/bank`.
>   - `DriverBankEditor` in `advance-ui.tsx` is shared with the pay dialog.
>   - The full account number is shown only with `advance.pay`.
> - **Checks:** the smoke test now runs 70 checks.
> - **Drivers page:**
>   - The list is sticky and runs the full height.
>   - The Bank account panel sits under Documents, so the two columns end evenly.
>   - The summary tiles are quick filters (new `assignment` filter on `GET /drivers`), with a "Showing … · Show all" bar.
> - **Cursor:** buttons app-wide now show the hand cursor (`globals.css`).
> - **Print / PDF** (`components/common/print.tsx`, print block in `theme.css`):
>   - The light theme is always forced while printing.
>   - Pages are A4, with a footer and page numbers.
>   - Reports get a letterhead with filters and who printed it, plus total tiles.
>   - Report tables have a brand header row repeated on every page, zebra rows, a totals band and coloured status dots.
>   - Reports with more than 7 columns print landscape.
>   - The saved PDF is named after the report.
>   - Print styles now hide only the top bar (`.vms-topbar`), no longer every `<header>`, so panel titles print.

> **P2, done 2026-10-08 (night), one by one:**
> 1. **Lane rate card** (`modules/rates`, page `/rates` under More):
>    - Fields per lane: freight, loading, unloading, net, market freight; applies from a date.
>    - Matching: every word of the rate's place must appear in the trip's place ("TCR" ⊂ "PERAMBALUR TCR"); see `lane-match.ts` and its tests.
>    - The FG Freight sheet can be imported (the month comes from a heading like "Jun'26").
>    - Freight check per month; board loads with no freight take the rate; the booking import fills blank freight and flags differences; dashboard alert.
>    - New permission `rate.manage`.
> 2. **Driver month-end:** a tab on `/advances`, plus `GET /drivers/month-end` and `/drivers/:id/statement`. The Excel export has "Driver totals" and "Advances" sheets. The driver page links to it.
> 3. **Excel in the client's own layouts** (`modules/exports`, panel on `/reports`):
>    - Today Booking: all 59 columns, with charges and margin filled in.
>    - Indent sheet.
>    - AppSheet Advance book: running monthly total, UTR, bank details.
> 4. **Fuel entry:**
>    - A duplicate bill number is refused.
>    - The same truck with the same litres within 3 hours returns 409 unless "Separate fill" is ticked.
>    - "Record diesel" is available on the board and in Vehicle 360. Fills link to the trip under way, and diesel shows in the booking export.
> - **Side panels:** the `components/ui/sheet.tsx` width fix means panels now honour their requested `sm:max-w-*`.
> - **Checks:** the smoke test now runs 65 checks, all passing.
> - **Restart needed:** new permissions and contract fields (`rate.manage`, `allowDuplicate`) reach a running dev server only after a restart.

> **P1, done 2026-10-08 (late):**
> - **Navigation:** 13 daily items in the sidebar. The rest are under a collapsible "More (12)" group; it is remembered and opens automatically on its pages. Alerts, Sync, Security and Appearance are reached from the top bar only.
> - **Search:** pages and trips (code or LR) added, and the search queries run in parallel. Phones get a search button.
> - **Dashboard:** rebuilt on `GET /dashboard/operations`:
>   - board status tiles that deep-link to `/board?status=…`;
>   - "Needs attention"; "Today" (movements, indents waiting, advances);
>   - trips under way; compliance and maintenance; recent activity.
>   - The developer roadmap strip and the security/user tiles were removed.
> - **Vehicle 360:** a control centre at the top of Overview (`GET /vehicles/:id/overview`):
>   - right now, with one-tap actions shared with the board (`components/operations/board-ui.tsx`);
>   - needs attention; this month's income, costs and profit; a merged activity timeline.
>   - Header tiles show the reported place and today's status when the truck has no GPS or fuel sensor. The documents badge counts missing documents.
> - **Phones:** bottom tab bar (Home, Board, Vehicles, Advances, Menu), a lighter top bar, chips that scroll sideways, and dashboard tiles that wrap.
> - **Checks:** the smoke test is now 44 checks, all passing. The browser walkthrough (`scratchpad/walk/p1.cjs`) at 1440 and 390 px recorded no errors.

> **MRF-first P0, done 2026-10-08 (night):**
> - **Model:** tenant SMS Logistics. Vendors (fleets): **MRF** (36 trucks from the truck list), **SMS Logistics** (other own trucks), and one per market-hire transporter. Customers = consignors (MRF, Britannia…).
> - **Importer:** `server/seed/excel-import.ts` loads in bulk, works in memory, then writes about 15 bulk operations in one transaction (Atlas round trip ≈ 65 ms). It is repeatable via import keys.
>   - In-transit rule: the latest booking per vehicle counts as in transit if it is at most 2 days old and not superseded by a placement or a newer trip.
>   - Trip advances become paid `driver_advances`.
>   - `npm run db:import -- --reset` rebuilds the database.
> - **Daily board:** `GET /board`, `PATCH /board/vehicles/:id/position`, `POST /board/load`. Status is derived from the trip, vehicle and assignment. UI at `/board`.
> - **Advances:** `modules/advances`, covering request → pay (UTR required, unique) / reject / cancel.
>   - Limits per type, plus a driver bank account (encrypted; full number shown only with `advance.pay`).
>   - Month statement; a paid advance posts a finance expense with source "advance".
>   - UI at `/advances`.
> - **Excel upload:** `POST /imports` (preview, then save) and `GET /imports` history; UI at `/imports`.
> - **Permissions added:** `advance.read/request/pay`, `data.import`.
> - **Router fix:** a hot-reloaded route now replaces the old handler. Before this, edits to services never reached a running dev server.
> - **Checks:** `scripts/api-smoke.ts` runs 37 end-to-end checks on a throwaway `<db>_smoke` copy; all pass.
> - **Next (P1, awaiting go-ahead):** Vehicle 360 control centre, dashboard rework, nav trimming, mobile pass.

> **Update 2026-10-08 (evening):**
> - **Demo Data mode removed** on request. The switch, the login panel, `modules/demo`, `seed/{demo,fleet,tracking}.ts`, the `db:seed:demo`/`db:reset:demo` scripts and `MONGODB_DEMO_DB` are gone, and the demo database was dropped. The app holds only the Excel import. The sections below that describe Demo Data are historical.
> - **Database is MongoDB Atlas Cluster0**, DB `sms_vms` (`apps/web/.env.local`). The URI is in non-SRV form because Node's SRV DNS lookup is refused on this network. Import: `IMPORT_ADMIN_PASSWORD=... npm run db:import` (from apps/web).
> - Build: `public/sw.js` is now generated from `scripts/sw.template.js` by `scripts/build-sw.mjs` (reads `.next`). The type check runs as its own step. `next build` was not completed because the machine ran out of memory.
> - Next: the MRF-first productization brief; the readiness assessment was given and is **awaiting the user's approval** before implementation.

## What this is

- **Source:** `origin/feature/vms-platform`, the real product. It's a monorepo:
  - `apps/web`: Next 16 UI, offline engine, MapLibre map, the login with Email / Driver (phone) tabs.
  - `apps/api`: NestJS on Postgres with row-level security (RLS), Redis/BullMQ and S3.
- **Goal:** keep **every screen and feature of `apps/web` unchanged**, and replace `apps/api` + `packages/db` with Next.js route handlers (`/api/v1/*`) on **MongoDB**, served by the same Next app.
- **Extra requirement:** a **Demo Data switch**. ON shows the bundled sample dataset (separate DB `vms_demo`, cookie `vms_data_mode=demo`); OFF reads the live DB `vms`.

**Where:**
- Worktree `C:\Users\hp\Desktop\vone_vms-platform`, branch `vms-platform-mongodb`, created from `origin/feature/vms-platform`.
- **Nothing is committed yet.** All work is uncommitted files in this worktree.
- Old branches are untouched.

**Read first:**
- `apps/web/src/server/PORTING.md`: the rules and mappings every port follows.
- `apps/web/src/server/core/*`

## Local environment

- **MongoDB 7** runs as a user-level single-node replica set, needed for transactions:
  `"C:\Program Files\MongoDB\Server\7.0\bin\mongod.exe" --dbpath C:\Users\hp\mongo-data\vms-rs --replSet rs0 --port 27017 --bind_ip 127.0.0.1 --wiredTigerCacheSizeGB 0.25`
  - Start it again after a reboot. It is already initiated as `rs0`.
  - The Windows "MongoDB" service needs admin rights to start, so it isn't used.
- **`apps/web/.env.local`** (git-ignored) holds:
  - `MONGODB_URI=mongodb://127.0.0.1:27017/?replicaSet=rs0`, `MONGODB_DB=vms`, `MONGODB_DEMO_DB=vms_demo`
  - generated Ed25519 `JWT_*` keys, `DATA_ENCRYPTION_KEY`, `CRON_SECRET`
  - `MFA_ENFORCEMENT=false` (development only)
- **Dependencies:**
  - `npm install` at the repo root is done.
  - `apps/web` gained `mongodb`, `server-only`, `jose`, `argon2`, `otplib`, `nodemailer` and `@types/nodemailer`.
  - Shared packages were built with `npx turbo run build --filter=@vms/contracts --filter=@vms/domain --filter=@vms/permissions`.
- **Type check** from the repo root: `npx tsc --noEmit -p apps/web/tsconfig.json`. It's memory-heavy.
- **Not run yet:** `next build` / `next dev` with the new backend, and no data seeded.

## Done

| Area | Files (`apps/web/src/...`) | State |
|---|---|---|
| Core framework | `server/core/` | Done, type-checks. Details in the table below. |
| API entry | `app/api/v1/[...path]/route.ts`, `instrumentation.ts` (starts the scheduler), `server/modules/index.ts` (loads every module), `server/modules/internal.ts` (POST `/internal/cron/:job`) | Done |
| Web config | `next.config.ts` (`output: "standalone"`, `serverExternalPackages` argon2/mongodb), `lib/api/client.ts` (API_BASE defaults to `/api/v1`) | Done |
| Auth (A) | `modules/auth/*` (all 17 `/auth/*` routes, AuthGuard registered, sessions/refresh rotation, MFA, OTP, catalog sync of permissions and roles), `infra/mail.ts`, `infra/sms.ts`, `infra/storage.ts` (GridFS + HMAC-signed blob URLs) | Done |
| Users (A) | `modules/users/users.service.ts`, `grant-policy.ts` | Service done, **routes missing** |
| Master data (B) | `modules/master-data/*` (vendors, customers + sites, suppliers, branches, routes) | Done |
| Fleet (B) | `modules/fleet/collections.ts`, `vehicles.service.ts` (complete, incl. `assertBranchUsable`), `numeric.ts` | **drivers/devices/documents services and routes missing** |
| Trips (C) | `modules/trips/*` (all routes, 1,000-line service, collections) | Done |
| Sync (C) | `modules/sync/sync.service.ts`, `collections.ts` | Service done, **routes and compaction job missing** |
| Tracking (D) | `modules/tracking/*`: collections, gps/telemetry/geofences services, geometry, live bus (SSE), jobs | **`routes.ts` and `scripts/gps-simulator.ts` missing** |
| Fuel (E) | `modules/fuel/*` (routes, service, job) | Done |
| Maintenance + compliance (E) | `modules/maintenance/*` | Done |
| Finance (F) | `modules/finance/*` (27 routes, ledger, GST billing, postings, P&L) | Done |
| Alerts (G) | `modules/alerts/`: collections, alert-engine, providers, mail/live adapters | **services, routes and jobs missing** |
| Seed (H) | `server/seed/tables.ts` (schema dump), `db.ts` (SeedDb/doc builder), `demo.ts`, `fleet.ts`, `tracking.ts` | **fuel/finance/maintenance/alerts seeds, sync backfill, runner, CLI missing** |

**Core framework, `server/core/`:**

| File | What it does |
|---|---|
| `env.ts` | environment loading |
| `context.ts` | request context (`requestContext` + `dataMode`) |
| `errors.ts` | error types |
| `mongo.ts` | `tx()` transactions; `col()` = scoped collection (row-level-security equivalent); `sys()` = unscoped; per-collection policy registry; automatic sync change-log (replaces the triggers); `afterCommit`; unique-violation helpers |
| `router.ts` | replaces NestJS guards, pipes, throttling, idempotency and problem+json errors |
| `audit.ts` | hash-chained audit log |
| `events.ts` | outbox, in-process consumers, relay |
| `scheduler.ts` | jobs (replaces BullMQ) |
| `collections.ts` | core collections, incl. `tenant_counters` (global, `_id = ${tenantId}:${key}`, field `value`) |
| `query.ts`, `crypto.ts`, `tenant-settings.ts` | shared helpers |

## Still to do, in suggested order

Sizes are rough. Each item's old source is in `apps/api/src/...`. Each agent's report described exact route lists; they're repeated here.

1. ✅ **DONE in session 2.**
   - Route files for users/roles/permissions, audit, health (with `skipThrottle`) and tracking/geofences, plus `scripts/gps-simulator.ts`. All type-checked, and all answer on the dev server.
   - `sync/routes.ts` is written but **not imported** in `sync/index.ts` until fleet exists, because `sync.service` imports `fleet/{drivers,devices,documents}.service`.
   - Core: added the `skipThrottle` route option.
   - Original notes:
   - `modules/sync/routes.ts`: all `authenticated`.
     - `GET /sync/status` → `syncService.status(auth)`
     - `GET /sync/pull` (query `syncPullQuery`) → `syncService.pull(auth, q.cursor, q.limit)`
     - `POST /sync/push` (status 200, body `syncPushRequest`) → `{ results: await syncService.push(auth, body.mutations) }`
     - Then import it in `sync/index.ts`.
   - `modules/users/routes.ts`:
     - `GET /users` (`user.read`, `listUsersQuery`)
     - `GET /users/:membershipId`
     - `POST /users` (`user.manage`, 201)
     - `PATCH /users/:membershipId`
     - `POST /users/:membershipId/resend-invite` (202 → `{status:"sent"}`)
     - `GET /roles` (`role.read`, `canAssignRole`)
     - `GET /permissions` (`role.read`, excluding `platform.*`)
   - `modules/tracking/routes.ts`:
     - `POST /gps/providers/:provider/webhook`: public, 202 → `telemetryIngest.receive(provider, header("x-vms-token") ?? query.token, body)`.
     - `GET /gps/stream` (`tracking.read`): SSE via `liveBus.sse({ tenantId, signal: request.signal, filter: e => (auth.scope==="tenant" || e.vendorId===null || auth.vendorIds.includes(e.vendorId)) && (!e.userId || e.userId===auth.userId) })`.
     - `tracking.read`: `GET /gps/live`, `GET /gps/health`, `GET /gps/vehicles/:id/current`, `GET /gps/vehicles/:id/history` (`trackQuery` → `gpsService.history(id, new Date(from), new Date(to), maxPoints)`).
     - `device.read`: `GET /gps/accounts`.
     - `device.manage`: `POST /gps/accounts`, `PATCH /gps/accounts/:id`, `POST /gps/accounts/:id/rotate-token` (200).
     - `geofence.read`: `GET /geofences` (`geofenceListQuery`), `GET /geofence-events` (`geofenceEventQuery`), `GET /geofences/:id`.
     - `geofence.manage`: `POST /geofences`, `PATCH /geofences/:id`, `DELETE /geofences/:id` (204).
     - Then import it in `tracking/index.ts`.
   - `modules/audit`: `GET /audit-logs` (`audit.read`, `listAuditLogsQuery`) → `auditService.list`.
   - `modules/health`:
     - `GET /health/live` → `{status:"ok"}`.
     - `GET /health/ready` pings Mongo → `{status:"ok", checks:{database:"ok"}}`, or a 503 problem+json.
2. **Fleet, the rest** (large, about 1,000 old lines). The fleet screens don't work until this is done.
   - `fleet/drivers.service.ts`:
     - grant/revoke app access uses `assertCanGrant` and `accessService.invalidate`.
     - Inserted memberships must set `vendorIds: [driver.vendorId]`.
     - Unique index names: `drivers_tenant_licence_uq`, `drivers_tenant_code_uq`, `drivers_tenant_user_uq`.
   - `fleet/devices.service.ts`: install needs the overlap check plus the old error messages.
   - `fleet/documents.service.ts`:
     - Maintain the `currentUnique` flag.
     - Keyset sort is expiresOn ascending with nulls last.
     - Core now treats `isCurrent === 0` as a delete.
   - `fleet/routes.ts`: every route of `fleet.controller.ts`.
     - Vehicles, drivers incl. app-access, devices incl. install/remove, documents incl. renew (201) and delete (204).
     - `/compliance/summary`.
     - Branches: GET is authenticated; POST and PATCH need `tenant.settings.update`.
     - Then import it in `fleet/index.ts`.
3. ✅ **DONE in session 2.**
   - `modules/files` (collection, service, routes, plus public signed `PUT`/`GET /files/blob/:token`), `modules/search`, `modules/tenants`.
   - Type-checked; answer correctly on the dev server.
   - Core: `mongoClient()` now reconnects after a failed connect.
   - Original notes:
   - `modules/files`: files collection (`tenantVendorOrTenant`), `files.service.ts`, routes:
     - `POST /files/uploads`, `POST /files/:id/complete` (200), `GET /files/:id`, `GET /files/:id/download-url`
     - public `PUT` / `GET /files/blob/:token` (PUT with `rawBody`) → `storageService.handleUpload` / `handleDownload`
   - `modules/search`: `GET /search` (`q` 2–60 characters; vehicles/drivers/vendors/customers through `likeRegex`; 5 per type, gated by `*.read`).
   - `modules/tenants`: `GET` / `POST /platform/tenants` (platform admin, `sys()`, invite the admin).
4. **Alerts, the rest** (large).
   - `alerts.service.ts`, `rules.service.ts`, `notifications.service.ts` (WhatsApp verify returns raw text; the status webhook uses `rawBody` + HMAC).
   - `routes.ts`. `/notifications/stream` uses `liveBus.sse`.
   - `jobs.ts`:
     - `alert-scanner`: 60 s, `runAsSystem` per tenant.
     - `notification-dispatcher`: 2 s, claims deliveries atomically through `raw().findOneAndUpdate`.
     - `housekeeping`: hourly. Includes the `sync_compact` port: remove superseded change-log rows, remove tombstones and `sync_mutations` older than 90 days, and `$max` `sync_counters.prunedBefore`.
     - `outbox-relay`: 30 s, `relayPendingEvents`.
     - `onDomainEvent("event-log")`.
5. **Reports, analytics, overview** (large).
   - `reports.service.ts`: 19 reports; CSV export with BOM and a formula-injection guard.
   - `analytics.service.ts`; routes `/reports`, `/reports/:key`, `/reports/:key/export`, `/analytics`.
   - `overview`: `GET /overview` (the dashboard) and `GET /audit-logs/activity`.
6. **Seed and Demo Data mode.**
   - Finish `server/seed`:
     - Ports of `packages/db/src/seed/{fuel,finance,maintenance,alerts}.ts`.
     - Sync backfill.
     - `seed/index.ts` `runSeed` in the old CLI order, starting with `syncCatalog(mode)` from `modules/auth/catalog`.
     - CLI `apps/web/scripts/seed.ts`, run with `tsx --conditions=react-server`. Add `tsx` to `apps/web` devDependencies.
     - npm scripts `db:seed`, `db:seed:demo`, `db:reset:demo`.
     - Seed data must set the flags newer code relies on:
       - `trips.underway`: true for dispatched, running and arrived trips.
       - `bills.activeNumber`.
       - `documents.currentUnique`.
       - `work_order_lines.vendorId`.
       - `memberships.vendorIds`.
   - `modules/demo`:
     - `setDemoInitializer`: seed `vms_demo` once, with an `app_meta` lock and a version.
     - `GET /demo/status` (public; demo accounts, planned password `Vms@Demo2026!`).
     - `POST /demo/reset`.
     - Skip MFA enforcement when `dataMode === "demo"` (in `modules/auth/guards.ts` and the MFA setup flow).
   - **UI** (the only UI changes allowed):
     - A "Demo data" switch in `components/shell/topbar.tsx`. It sets the cookie, reuses the existing "unsynced changes" sign-out dialog, signs out and goes to `/login`.
     - On the login page: a banner plus one-click demo account sign-in.
     - A "Demo data" badge in the shell.
7. **Build and deploy.**
   - `apps/web` scripts: dev, build, start. Remove `flatten-segments`.
   - Adapt `scripts/build-sw.mjs` to the server build. **Fix `public/sw.js` so it never intercepts `/api/`**, because API responses would otherwise be cached across users and data modes. It also assumed trailing slashes.
   - Root `package.json` / `turbo.json`: drop `apps/api` and `packages/db` from the default pipelines. Mark them deprecated; don't delete them.
   - `vercel.json`: Next server build with root `apps/web`; cron GET with `Authorization: Bearer CRON_SECRET`. Add a GET handler and Bearer support in `modules/internal.ts`.
   - `infra/docker/compose.yml`: a MongoDB 7 replica set plus Mailpit.
   - `apps/web/Dockerfile`: `outputFileTracingRoot` = repo root; the server is at `.next/standalone/apps/web/server.js`.
   - `.env.example` files; `scripts/generate-dev-keys.mjs`.
   - Docs: a migration section in `docs/architecture.md`, and the README.
8. **Integration and test.**
   - Full type check, `next build`, seed live + demo, then sign in.
   - Smoke-test every screen in both data modes, plus offline sync and live tracking (simulator).

## Dev server

- `cd apps/web && npx next dev --port 3200` serves the real login at http://localhost:3200/login.
- These ports are **not** this app:
  - Port 3000: an old `C:\Users\hp\vone_vms` dev server, not ours.
  - Port 3100: the old prototype, now stopped.

## Core follow-ups (requested by agents, not done yet)

- **Reconnecting:** `mongoClient()` caches a rejected connection promise. Reset it on failure so the app reconnects.
- **New route options:**
  - `skipThrottle` for health checks and the GPS webhook.
  - Per-user (not per-IP) keys for route throttles on authenticated routes.
- **Missing headers:** helmet-style security headers (CSP, nosniff) and CORS. They only matter if another origin will call the API.
- **Non-atomic wrapper:** `ScopedCollection.findOneAndUpdate` reads, then updates by `_id`, so it isn't an atomic claim. Queue and claim code must use `raw()`. Document this, or add an atomic variant.
- **Optional:** a shared `nextTenantCounter(key)` helper. Trips, finance and maintenance each implement the same thing.
- **Already fixed today:**
  - `insertIgnore` is transaction-safe (it checks `_id` first).
  - `tenant_counters` is registered once, in core.
  - The sync log treats `isCurrent === 0` as a delete.

## Known behaviour differences (accepted so far)

- **Decimals:** stored at column scale ("12" → "12.00"). Fuel and maintenance money math now uses exact decimals instead of floats.
- **Sorting:** text uses binary order, not Postgres collation, so mixed-case names may order differently. NULL ordering is reproduced in code where it mattered.
- **One-at-a-time constraints** (one active trip, one open assignment, one current document): partial unique indexes on explicit flags (`underway`, open assignment, `currentUnique`, `activeNumber`) plus in-transaction checks. Error messages are unchanged.
- **In-memory state:** the live bus and access caches are per server process. Running several instances would need a shared bus and accepts up to 60 s of cache staleness.
- **Sessions:** still read from MongoDB on every request, so revocation stays immediate.
- **Telemetry:** the BullMQ queue is now a `telemetry_jobs` collection with atomic claims. The webhook returns 202 and processing happens in the background. Retention deletes whole months instead of dropping partitions.

## Earlier, abandoned work (for context only)

`C:\Users\hp\Desktop\vone_vms`, branch `standalone-mongodb`, rebuilt the old `main` prototype by mistake. It isn't used. Its client-call analysis is still useful: `Documents\V-one Documents\New\V-ONE-VMS-Client-Call-2026-10-08-Analysis.md` covers the MRF tracking board, advances flow, indents and freight framework requirements. A later phase can map them onto this platform.
