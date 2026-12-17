# SMS Logistics VMS: code review and audit report

**Date:** 12 December 2026 · **Commit reviewed:** `58c11eb` (branch `main`) · **Scope:** `apps/web`, `packages/contracts`, `packages/domain`, `packages/permissions`. The retired `apps/api` and `packages/db` were not reviewed, but they still pull vulnerable packages into the install (see D3).

The fix plan that goes with this report is `docs/audit/FIX-PLAN-2026-12-12.md`. Finding IDs (S1, M3, F2 …) are the same in both.

## 1. Summary

The code is well built in most places. Login tokens, password hashing, encryption of bank numbers, tenant isolation between organizations, input validation and export escaping are all done properly, and every route declares who may call it (section 9 lists what was checked and found sound).

The serious problems fall into five groups.

1. **Access control has holes inside a vendor and between organizations.** A driver's "own records only" scope is treated as "the whole vendor" by the data layer, and several services forget to narrow it. A driver can therefore download every booking sheet and rate card of the vendor, download other drivers' licence scans, and edit finance entries. Separately, an administrator in one organization can take over a person who has a pending invitation in another organization (S1).
2. **Money can be counted twice.** The same trip can be put on two invoices, retries of money forms create duplicates because the browser makes a new idempotency key on every click, and a fuel fill can be charged to any trip.
3. **Month and date arithmetic is wrong.** The month range used for the freight check and drivers' month-end statements is off by one to three days in most months: October leaves out 31 October, and November includes 1 December.
4. **Background work does not fit Vercel.** Jobs designed to run every 2 to 60 seconds (alerts, notification retries, GPS processing) run once a day. Large fuel imports and import undo cannot finish inside the 60-second limit.
5. **The frontend wastes requests and hides failures.** Every sync refetches every open query, failed loads look like empty lists, search boxes fire on every keystroke, and the query cache survives sign-out.

| Area | Critical / High | Medium | Low |
|---|---|---|---|
| Security and access control (S) | 9 | 10 | 12 |
| Money and data integrity (M) | 5 | 6 | 3 |
| Dates and money arithmetic (T) | 1 | 4 | 3 |
| Background jobs and Vercel limits (J) | 3 | 1 | 2 |
| Query performance and API design (P, A) | 0 | 8 | 6 |
| Frontend state, data fetching and reuse (F) | 0 | 12 | 11 |
| Dependencies (D) | 1 | 2 | 0 |

## 2. How this review was done

- **Five passes:** the `/code-review` correctness pass (medium effort), and four focused read-only audits: backend security, backend efficiency and edge cases, frontend, and dependencies. Every finding cites file and line.
- **Checked by hand:** the findings marked **✔** in the tables below were re-read in the code. Some were also reproduced with a small script, for example the month-range bug and the open-redirect strings run through Node's URL parser. The other findings come from the auditors' reading of the cited lines and are marked **R**.
- **Not done:** the app was **not run** and no database was touched. The only database configured is the live production `sms_vms`, and the project rule is never to use it for walkthroughs. Phase 0 of the fix plan sets up a throwaway database so each fix can be shown working end to end.

## 3. Results of the project's own checks

| Check | Command | Result |
|---|---|---|
| Install | `npm ci` | Passed. 4 install scripts are held for approval (`ssh2`, `esbuild`, `unrs-resolver` and one more); they were not needed for the checks below. |
| Type check | `npm run typecheck` | Passed, 7 of 7 tasks. |
| Lint | `npm run lint` | Passed with 0 errors and 17 warnings, all unused variables named `_id`, `_area`, `_stops` and so on. |
| Unit tests | `npm test` | Passed: 135 tests (permissions 15, domain 77, contracts 6, web 37). |
| Dependency audit | `npm audit` | 43 advisories across the whole install (3 critical, 10 high, 30 moderate). 19 of them are in packages the live app ships (3 critical, 6 high, 10 moderate). |

The unit tests cover domain rules and contracts only. None of the access-control holes, the month bug or the double-billing race below is caught by a test.

## 4. Security and access control

| ID | Sev. | Finding | Where | ✔/R |
|---|---|---|---|---|
| S1 | **High** | **Cross-tenant account takeover through invite links.** `POST /users` finds the person by email across all tenants and adds an "invited" membership. `invite-link` then mints a password token for that global user. Setting the password activates the person's pending memberships in every tenant. An admin of tenant B can thus take over the not-yet-activated first admin of tenant C. | `users.service.ts:80-95, 219-228`; `auth.service.ts:339, 428-431` | ✔ |
| S2 | **High** | **Privilege escalation through invite links.** `inviteLink()` and `resendInvite()` never call `canAssignRole`, which `update()` does call. A vendor admin can mint a link for an invited higher role (fleet or operations manager) and sign in with it. | `users.service.ts:206-228` | ✔ |
| S3 | **High** | **Drivers can create, edit and submit finance entries and supplier bills for their whole vendor.** The driver role has `finance.create`, and the finance services apply only the vendor scope. No driver screen uses this permission. | `roles.ts:228`; `mongo.ts:239`; `finance.service.ts`; `billing.service.ts` | ✔ |
| S4 | **High** | **A driver can download any file of the vendor,** including other drivers' licence and ID scans, and can attach uploads to any driver or vehicle. | `files.service.ts:105, 125-129`; `mongo.ts:239` | ✔ (scope) / R |
| S5 | **High** | **A driver can download the vendor's Today Booking and Indent sheets** (up to 400 days: freight, expenses, advances, other drivers' names) and read the full rate card, lane costs, places and trip search results. These routes check only `trip.read`. | `exports/index.ts:74-88, 259-300, 430-440`; `rates`, `trips/lane-costs.ts`, `search/routes.ts:51-56` | ✔ |
| S6 | **High** | **Editing a finance entry skips the checks that creating one runs.** The vehicle and trip are not checked against the vendor, the category is not checked for being active and of the right kind, and the receipt file is not checked. | `finance.service.ts:145` vs `:100-114` | R |
| S7 | **High** | **Password guessing is effectively unlimited.** The failed-login counter is read, incremented in memory and written with `$set`, so 50 parallel guesses all write "1" and the account never locks. The rate limit is an in-memory map per server instance, keyed by IP only, so on Vercel it does not hold. | `auth.service.ts:506-512`; `router.ts:141-153, 305` | ✔ |
| S8 | **High** | **Open redirect after sign-in.** `safeNext` accepts `/\evil.com` and `/<TAB>/evil.com`, which the browser turns into `https://evil.com/`. A signed-in user who opens a crafted `/finance-login?next=…` link is sent to a phishing page. | `components/auth/login-screen.tsx:20-22` | ✔ |
| S9 | **High** | **The query cache survives sign-out and user change.** Nothing calls `queryClient.clear()`. The next user on the same tab sees the previous user's cached lists. Five query keys (users, roles, vendors, audit, sessions) are not even scoped by tenant, so they also leak across "Switch organization". | `lib/auth/session.ts:97-134`; `providers.tsx`; `users/page.tsx:351` and others | R |
| S10 | Medium | **An uploaded file can be replaced after it was verified.** The signed upload link still works after `/files/:id/complete`, and downloads serve the newest version. | `infra/storage.ts:124-155` | R |
| S11 | Medium | **A vendor-scoped user with `rate.manage` can edit the tenant-wide rate card.** | `rates.service.ts:90-140` | R |
| S12 | Medium | **A driver's bank account can be changed with no second approval.** Accounts staff then pay the new number; the only trace is an audit row. | `advances.service.ts:750-786` | R |
| S13 | Medium | **No browser security headers.** There is no CSP, no `frame-ancestors` or X-Frame-Options (the admin UI can be framed for clickjacking), no Referrer-Policy and no Permissions-Policy. | `next.config.ts`; `vercel.json` | ✔ |
| S14 | Medium | **Anyone can lock a known account, and the lock reveals which emails exist.** Five wrong passwords lock the account for 15 minutes, repeatable forever. The `account_locked` reply appears only for real accounts and skips the slow hash, so it is also faster. | `auth.service.ts:68-77` | R |
| S15 | Medium | **`POST /users` leaks another tenant's user details** (name, phone, last sign-in) and silently adds an existing person to the caller's organization. | `users.service.ts:80-95, 135, 246-276` | R |
| S16 | Medium | **Scoped `updateOne` and `findOneAndUpdate` re-apply the write by `_id` only,** so a guard such as `status: "requested"` is lost outside a transaction. `$unset` and `$rename` of `tenantId`/`vendorId` are not checked. Every money path runs inside `tx()` today, so this is not exploitable yet. | `core/mongo.ts:384-389, 457-514` | R |
| S17 | Medium | **Turning on two-factor sign-in does not end existing sessions,** and the guard never checks `session.mfaVerified`. | `guards.ts:68-71`; `auth.service.ts:375-396` | R |
| S18 | Medium | **A sign-in flood slows every sign-in.** Each failed login appends to one shared audit-chain document inside a transaction. | `audit.ts:76-81` | R |
| S19 | Medium | **Offline data stays on the device when a session expires or is revoked.** Only a deliberate sign-out deletes it. | `lib/auth/session.ts:129-134` | R |
| S20–S31 | Low | S20, excel import: a zip bomb can exhaust memory (`imports/wizard.ts:68-86`). S21, GPS webhook: no rate limit, token accepted in the query string, a repeated `token` causes a 500 (`tracking/routes.ts:28-37`). S22, client IP taken from the first X-Forwarded-For value (`router.ts:255-257`). S23, role and membership caches lag up to 60 s on other instances. S24, `/notifications/stream` ignores `alert.read`. S25, audit hash chain has no key. S26, WhatsApp challenge echoed as `text/html`. S27, forgot-password: timing reveals which emails exist, and there is no per-email limit. S28, refresh-token 30-second grace window. S29, a malformed URL path returns 500 (`router.ts:113`). S30, finance entries have no maker-checker. S31, MongoDB duplicate-key errors log email and phone values. | various | R |

## 5. Money and data integrity

| ID | Sev. | Finding | Where | ✔/R |
|---|---|---|---|---|
| M1 | **High** | **A trip can be billed on two invoices.** The "already billed" check only reads, and nothing is written to the trip, so two concurrent invoices both pass. A manual invoice line with a `tripId` skips the check entirely, and one trip can sit in both `tripIds` and `lines`. | `billing.service.ts:110-175, 532-540` | R (two auditors) |
| M2 | **High** | **Retries of money forms create duplicates.** Finance entries, fuel fills, payments, bills, invoices, vehicles, drivers and users create `crypto.randomUUID()` inside `mutationFn`, so every click is a new key. Advance requests and settlements send no key at all. `createPayment` has no duplicate guard of its own. | `finance-ui.tsx:122`; `fuel-ui.tsx:92`; `billing/page.tsx:65, 315, 558`; `advance-ui.tsx:127-142` | ✔ |
| M3 | **High** | **A request killed at the 60-second limit blocks its idempotency key for 24 hours.** The key stays "processing" and every retry gets 409. The offline sync replay and the create-trip dialog reuse keys, so they hit this. | `core/router.ts:404-436` | ✔ |
| M4 | **High** | **A fuel fill can be charged to any trip.** A `tripId` sent by the client is stored without checking that it belongs to the vehicle or vendor. The automatic lookup also attaches fills to cancelled or aborted trips. | `fuel.service.ts:253-260` | ✔ |
| M5 | **High** | **The Excel import can overwrite board actions made while it runs.** It reads outside a transaction and writes by `_id` with no version check. It also *sets* the trip-code counter, so a trip created on the board during an import makes the whole import fail on a duplicate code. | `seed/excel-import.ts:270-286`; `seed/db.ts:168` | R |
| M6 | Medium | **Loading a truck on the board is not one transaction.** Two dispatchers can load the same truck, and a failed "start" leaves the new trip behind. | `board.service.ts:302-328` | R |
| M7 | Medium | **After-commit callbacks queued by an aborted transaction attempt still run,** so alert and live-update events can be published twice or for rolled-back changes. | `core/mongo.ts:94-124` | R |
| M8 | Medium | **Rate lookup ignores vehicle type** (a 20 ft and a 32 ft rate on the same lane: whichever comes first wins), and an older specific rate beats a newer general one. | `rates/lane-match.ts:27-39` | R |
| M9 | Medium | **Editing a rate into an existing lane returns 500** (duplicate key), and vehicle type, cluster and notes cannot be cleared. | `rates.service.ts:103-125` | R |
| M10 | Medium | **Deleted and rejected records leak into totals:** vendor summary and fuel efficiency count soft-deleted trips, and the booking export counts rejected fills in Diesel Liters and Mileage. | `reports.service.ts:335, 542`; `exports/index.ts:294-297` | R |
| M11 | Medium | **Report totals are summed over 5,001 rows while 5,000 are shown,** and they are partial whenever a report is truncated. | `reports.service.ts:122-124` | R |
| M12–M14 | Low | M12, duplicate checks that read before writing can be raced: payment reference, fuel bill number, recovery reference (no unique indexes). M13, advances paid to a payee with no vendor never post to finance (unverified whether intended). M14, on board load a freight of ₹0 is treated as "no rate". | various | R |

## 6. Dates and money arithmetic

| ID | Sev. | Finding | Where | ✔/R |
|---|---|---|---|---|
| T1 | **High** | **Month ranges are wrong in most months.** The start is built at IST midnight, which is the previous day in UTC, and `setUTCMonth(+1)` keeps that day number. Reproduced: October ends on 30 Oct 18:30 UTC (misses 31 Oct), March ends on 28 Mar (misses 29 to 31), and November includes 1 Dec. This affects the freight check, the dashboard's "differs from rate card" count and **drivers' month-end statements**. | `rates.service.ts:141-143`; `advances/month-end.service.ts:17-21` | ✔ |
| T2 | Medium | **Advances land in different months on different screens:** the summary uses the paid date, while the board, driver statement and month-end use the request date. | `advances.service.ts:233` vs `:257, 861`; `month-end.service.ts:34` | R |
| T3 | Medium | **Money is summed as floating point** (`$toDouble`, `Number()` sums, a float multiply in `tripIncome`), against the project's exact-decimal rule. | `board.service.ts:119, 223, 310`; `advances.service.ts:231-270, 862`; `packages/domain/src/trip.ts` | R |
| T4 | Medium | **Impossible dates are accepted.** `2026-02-30` passes the `day` pattern and is stored, then read as 2 March. `2026-13` gives an invalid date. | `packages/contracts/src/operations.ts:11`; `dashboard.ts:10` | R |
| T5 | Medium | **Some invalid trip edits return 500 instead of 422** (`checkTimes` throws a plain `Error`), and the contract compares ISO strings as text. | `trips.service.ts:1072-1080`; `packages/contracts/src/trips.ts:133` | R |
| T6–T8 | Low | T6, UTC is used where IST is meant (licence expiry, trip-code year on 1 January before 05:30, maintenance month), and +5.5 h is hard-coded about 10 times. T7, browser "today" uses the device time zone. T8, money is shown rounded to whole rupees. | various | R |

## 7. Background jobs and Vercel limits

| ID | Sev. | Finding | Where | ✔/R |
|---|---|---|---|---|
| J1 | **High** | **Jobs built to run every 2 to 60 seconds run once a day.** The one Vercel cron is `30 0 * * *`. GPS-offline and trip-delay alerts, escalation, notification retries and the outbox relay therefore run daily. `kickDispatcher` runs fire-and-forget after the response, which serverless does not guarantee. The cron runs the jobs one after another with no time budget, and `runJob` swallows errors, so a failing cron still reports success. | `vercel.json`; `internal.ts:20-22`; `core/scheduler.ts:36-37`; `alert-engine.ts:81-87` | ✔ |
| J2 | **High** | **Fuel import goes row by row** (each row is a full transaction of about 10 round trips, up to 5,000 rows). It will pass 60 seconds, leave a partial import with no run record, and fuel imports cannot be undone. | `imports/wizard.ts:330-420` | R |
| J3 | **High** | **Undoing a large import cannot finish:** one transaction does about 9 round trips per finance entry plus 2 sync-log writes per trip. | `imports/batches.ts:111-157` | R |
| J4 | Medium | **Full GPS tracks are loaded inside the trip-completion transaction** (a multi-day trip is more than 26,000 points). | `trips.service.ts:390-422, 1236-1246` | R |
| J5–J6 | Low | J5, `event_outbox` and `processed_events` grow forever. J6, the unbilled-refills job is registered twice with two implementations. | `alerts/jobs.ts:489-500`; `fuel/jobs.ts`; `tracking/jobs.ts` | R |

## 8. Query performance and API design

| ID | Sev. | Finding | Where |
|---|---|---|---|
| P1 | Medium | **The trips list sorts on a computed field,** so every page, cursor pages included, scans and sorts all matching trips. | `trips.service.ts:197-246` |
| P2 | Medium | **Two queries have no lower date bound:** dashboard `busyByDay` (then loops days × trips) and the vehicle-utilization report. | `dashboard.service.ts:110-131`; `reports.service.ts:368-371` |
| P3 | Medium | **The route filter, places list and lane costs scan whole collections** (lane costs runs on every create-trip dialog). | `dashboard.service.ts:81-85`; `trips/places.ts`; `trips/lane-costs.ts` |
| P4 | Medium | **Indexes are missing for filters in daily use:** trips (status + completedAt, importBatchId); finance_entries.tripId; fuel_transactions (billNumber, tripId); driver_advances (paymentReference, paidOn, vehicleId, importBatchId); trip_stops (kind + name). | `*/collections.ts` |
| P5 | Medium | **The board overview is recomputed in full on every dashboard load,** including the whole monthly freight check. | `board.service.ts:211-236` |
| P6 | Medium | **Every write in a tenant updates the same two counter documents** (sync log and audit chain). The sync log costs 2 round trips per changed document, and scoped `updateOne` costs 3. | `core/mongo.ts:553-605`; `core/audit.ts:76-79` |
| P7 | Medium | **The alert scan loads every invoice ever** and re-resolves paid ones on every run. | `alerts/jobs.ts:300-330` |
| P8–P11 | Low | P8, fuel efficiency runs 8 aggregations one after another. P9, import `Writes.update` is quadratic. P10, the board silently caps at 2,000 vehicles. P11, `Math.max(...bigArray)` in lane costs. | various |
| A1 | Low | **API shape:** a wrong HTTP method returns 404 instead of 405. Endpoints are duplicated (`/advances/limits` and `/settings`; `/advances/:id` and `/:id/detail`; `/account/advances` and `/list`). `POST /devices/:id/remove` puts a verb in the path. Files go up as base64 in JSON, close to Vercel's 4.5 MB body limit. `rates.list` has no pagination, and `unbilledTrips` loads all candidates before slicing. | various |

Things that are already right: one error format everywhere (problem+json), cursor pagination, batched lookups in list mappers (no N+1), bookings and indents imports flushed in one short transaction, and division by zero guarded in cost per km and km per litre.

## 9. Frontend

| ID | Sev. | Finding | Where |
|---|---|---|---|
| F1 | Medium | **Every sync refetches every open query.** `invalidateQueries()` runs with no filter after every push, every pull page with changes, and every queued write, and pull runs every 30 s. Combined with refetch-on-focus and no `staleTime` on reports and dashboard, this causes refetch storms. | `lib/offline/engine.ts:150-155, 116, 209, 291, 384`; `providers.tsx:18-19` |
| F2 | Medium | **Failed loads look like empty lists or "not found".** 30 files never check `isError`, so a network error shows "No vehicles found", "No trips here", "not found / no access", or a skeleton forever. | `vehicles/page.tsx:462`; `trips/page.tsx:530`; `trips/view/page.tsx:126`; `finance/page.tsx:202, 397`; `fuel/page.tsx:373` … |
| F3 | Medium | **A temporary server error on token refresh signs the user out** mid-form; any non-OK response is treated as "session ended". | `lib/api/client.ts:80-81`; `session.ts:87-90, 129-134` |
| F4 | Medium | **Search boxes have no debounce** on 7 pages, and there are 4 copies of debounce logic elsewhere. | `advances/page.tsx:91`; `customers`, `vendors`, `devices`, `rates`, `users` pages |
| F5 | Medium | **Lists that load more pages and also poll re-download every loaded page** each tick (advances every 60 s, trips every 30 s). | `advances/page.tsx:121`; `trips/page.tsx:372` |
| F6 | Medium | **Sample fuel data can be copied and sent on WhatsApp as if real,** which breaks the "real data only" rule; message times use the device time zone. | `reports/page.tsx:124-211` |
| F7 | Medium | **Signing in drops the link's query string,** so a shared `/trips/view?id=…` opens "No trip selected". | `app-shell.tsx:45`; `(account)/layout.tsx:22` |
| F8 | Medium | **Pickers silently stop at 200 records,** and the same vehicle list is cached under three keys. | `advance-ui.tsx:71`; `fuel-ui.tsx:60`; `maintenance-ui.tsx:67`; `billing/page.tsx:32` … |
| F9 | Medium | **The saved fleet filter is not scoped by tenant or user,** so after a switch the board is empty. | `board/page.tsx:83`; `dashboard/page.tsx:58`; `month-end.tsx:32` |
| F10 | Medium | **Sync failures are invisible outside /sync:** the indicator shows "3 to sync" forever. | `sync-indicator.tsx:13-36` |
| F11 | Medium | **Documents may not open on iPhone:** `window.open` runs after an `await`. Unverified on a device. | `lib/upload.ts:52-53` |
| F12 | Medium | **Requests cannot be cancelled:** `api()` takes no `signal`, so superseded searches keep downloading. | `lib/api/client.ts:162-183` |
| F13 | Low | **Forms are built three ways** (react-hook-form, `useFormState`, raw `useState`). | — |
| F14 | Low | **24 dialogs are hand-rolled,** and the error banner class is copied 17 times. | — |
| F15 | Low | **Hand-rolled tabs have no keyboard support** (9 pages). | — |
| F16 | Low | **35 raw tables and 15 copied status-colour maps,** while `common/status.tsx` exists. | — |
| F17 | Low | **Some invalidations are missing or stale:** advances do not refresh account or dashboard; invoicing does not refresh trips; one invalidation targets an unused `["overview"]` key. | — |
| F18 | Low | **The board is fetched under two keys.** | — |
| F19 | Low | **The "live" badge appears before the stream connects.** | — |
| F20 | Low | **Month-end rows open twice.** | — |
| F21 | Low | **The vehicle tab is not kept in the URL.** | — |
| F22 | Low | **Some editable lists use the array index as their key.** | — |
| F23 | Low | **Very large files:** `billing/page.tsx` (928 lines), `dashboard/panels.tsx` (1,084), `import-wizard.tsx` (798), `create-trip-dialog.tsx` (797), `trips.service.ts` (1,311), `excel-import.ts` (1,080). | — |

Things that are already right: the access token is kept in memory only with an HttpOnly refresh cookie, CSRF header and cross-tab refresh lock; bank numbers never reach IndexedDB; sign-out deletes offline data; MapLibre and the live stream clean up after themselves; pdf-lib and exceljs are server-only; dashboard filters live in the URL; money buttons are disabled while saving, and status actions send a version.

## 10. Dependencies

| ID | Sev. | Package | Finding | Reachable in the live app? |
|---|---|---|---|---|
| D1 | High | `next` 16.4.0 | Several advisories, including remote code execution through image optimization of SVGs and through `use cache`, and a denial of service through server actions. Fixed in 16.4.6. | **No.** Images are unoptimized, and the code has no `use cache`, `unstable_cache` or server actions. Upgrade anyway: it is a patch release. |
| D2 | Medium | `mongodb` 6.21.0 | SRV lookup redirect (not reachable: the URI uses the direct form); **a timeout can hand one request's database reply to another (reachable)**; an OIDC issue (not used). The fix is driver 7.x, a major version. | Partly |
| D2b | Medium | `zod` 4.6.5 (high), `nodemailer` (moderate) | Memory exhaustion on oversized collections (bodies are already size-capped); address-parser issues (SMTP is not configured yet). Both fixable without breaking changes. | Low |
| D3 | Medium | `exceljs` 4.4.0 → `unzipper`, `uuid` | Zip Slip in `unzipper` (the app only reads from memory, not to disk, so it is not reachable) and a `uuid` bounds issue. There is no patched exceljs 4.x; npm suggests a downgrade, which should be refused. | No |
| — | — | `@nestjs/*`, `multer`, `body-parser`, `testcontainers`, `drizzle-kit` | All in the retired `apps/api` and `packages/db`. Removing those folders clears roughly half of the 43 advisories. | No (not shipped) |

## 11. Code hygiene

- **Duplicated logic:** four decimal implementations (`finance/decimal.ts`, `fuel/decimal.ts`, `trips.service.ts:1264-1290`, `Money` in `@vms/domain`), four copies of `nextTenantCounter`, three of `zonedMidnight`, and about six of `todayIST`.
- **`tx()` is used inconsistently:** trips wraps plain reads in transactions, while other modules read outside them.
- **Stale documentation:** `README.md` and `docs/architecture.md` still describe the retired NestJS, Postgres and Docker setup, including demo accounts and passwords that no longer apply.
- **Lint:** 17 unused-variable warnings.

## 12. Decisions that need the owner or client

These choices change behaviour that users see, so they are listed in the fix plan as questions rather than decided here.

1. **Drivers and finance entries (S3):** remove `finance.create` from drivers (nothing uses it today), or keep it limited to their own entries for a future driver-expense screen? The plan defaults to removing it.
2. **Bank account changes (S12):** require approval by someone who can pay advances?
3. **Maker-checker on finance (S30):** should a finance manager be able to approve their own entry?
4. **Paise on screen (T8):** show two decimals on finance and advance screens?
5. **Sample fuel data (F6):** remove the sample view, or keep it with a clear "SAMPLE" marker and sharing disabled?
6. **Alert timing (J1):** is a 5-minute delay acceptable for GPS and trip-delay alerts? This decides whether Vercel Pro cron is enough or an external scheduler is needed.
7. **Removing `apps/api` and `packages/db`:** this is already listed as open in `CLAUDE.md`, and it now also clears half the dependency advisories.
