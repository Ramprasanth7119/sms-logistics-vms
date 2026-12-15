# Fix progress against FIX-PLAN-2026-12-12

One section per phase: what changed, how it was checked, and the decisions taken on the owner's behalf.
Nothing here is committed yet.

## Phase 0: preparation (done 2026-12-14)

- Vitest now has two projects. `unit` runs `src/**/*.test.ts`. `integration` runs `test/integration/**/*.test.ts` against a throwaway MongoDB replica set (mongodb-memory-server, using the local `mongod` when one is installed). Every test file gets its own database and its own signing keys.
- `test/integration/world.ts` builds three organizations, two vendors and one user per role, including a driver with no driver record and an invited admin of a third organization.
- Not done yet: the baseline screenshots (step 0.5). They are taken before Phase 8, the first phase that touches screens.

## Phase 1: access-control holes (done 2026-12-14)

What changed:

1. **Drivers see only their own data.** A driver's files, uploads, trip search and trip list are limited to their own driver records, the vehicles they drive and the files they uploaded. The booking, indent and advance sheets, the rate card, the lane costs and the place list refuse drivers (a new `denySelf` route option). The booking and indent sheets now need `report.export`, like every other export.
2. **Drivers lost `finance.create`.** The driver portal never used it.
3. **Editing a finance entry runs the checks that creating one runs.** Category kind and status, the vendor, and the vehicle, trip, driver, supplier, customer and receipt all belong together. An entry dated in a closed period can no longer be edited.
4. **Invitations cannot be used to take over an account.** A set-password link now opens only the one membership it was made for. Nobody can make a link or resend an invitation for a role above their own. An organization that adds someone who already belongs to another organization never sees that person's name or phone, and cannot make a set-password link for them: they accept from their own email.
5. **Rate card changes need an organization-wide user.**
6. **Live alert updates go only to holders of `alert.read`.** Everyone still gets their own notifications.

How it was checked:

- `test/integration/phase1-access.test.ts`: 19 tests through the real router. The full suite is 59 of 59 passing, the typecheck is clean, and lint has 0 errors (the 17 warnings all predate this work).
- Through the running dev server on the throwaway `vms_dev` database: a real driver ("Ramamoorthy") was given app access and signed in with a one-time code. They get 403 on the three office sheets, the rate card, the rate check, places, lane costs and finance writes, and an empty trip search. Their portal calls (`/account/advances`, `/account/advances/list`, `/notifications/inbox`) still answer 200. The admin still downloads the booking sheet and reads the rate card.

Decisions taken on the owner's behalf:

- Drivers lose `finance.create` (plan owner decision 1, the plan's default).
- Fleet managers, vendor operators and viewers no longer download the booking and indent sheets, because those now need `report.export` like every other export.
- Invitation links issued before this change (at most 7 days old) still work the old way until they expire.

## Phase 2: sign-in hardening and rate limiting (done 2026-12-14)

What changed:

1. **One limiter for every server instance.** Counts live in MongoDB (`rate_limits`, one document per window, removed by a TTL index, keys stored hashed). It replaces the in-memory map, which each Vercel instance kept separately. Limits: 10 sign-ins per email per 15 minutes, 30 per address per minute; 5 one-time codes per phone per 15 minutes (10 checks); 3 password-reset requests per email and 20 per address per hour; 120 GPS posts per device token per minute; 10 exports, imports or PDFs per user per minute; and the existing per-user API limit. A database failure lets requests through and is logged, except sign-in, which refuses after three failures in a row. Limits now also apply in tests.
2. **Failed sign-ins count exactly and cannot lock the owner out.** The counter is one atomic database step. Five failures start a 15-minute cool-down for that email from that address only. The reply is the same `invalid_credentials` as an unknown account, after the same password-check work. Failures are recorded in a separate `auth_events` collection (kept 90 days), not in the hash-chained audit log; the platform overview now counts them from there. A password reset ends any cool-down.
3. **Two-factor covers sessions that already exist.** A session that never passed two-factor stops working once its user has two-factor. Turning two-factor on ends the user's other sessions. Turning it off needs a current code or a recovery code as well as the password; the security settings page has the extra field.
4. **Edges.** The GPS webhook refuses a token in the address (422, naming the `X-VMS-Token` header) and repeated token headers; the GPS settings page now shows Traccar's `forward.header` setting instead of `?token=`. A badly encoded path answers 400 instead of 500. Duplicate-key errors are logged by index name only. The WhatsApp check replies as plain text.
5. **Password-reset requests answer before any lookup**; the email is sent after the reply (Next `after()`).
6. **Membership changes apply on the next request.** The access cache is checked against the membership's version on every request (one small read), on every instance.
7. **Client address only from a trusted header**: Vercel's own header on Vercel, `TRUSTED_PROXY_HEADER` when self-hosted, `x-forwarded-for` only in development.

How it was checked:

- `test/integration/phase2-signin.test.ts`: 15 tests. The full suite is 74 of 74, contracts 6 of 6, typecheck clean, lint 0 errors (17 older warnings).
- Against the running dev server on `vms_dev`: 20 wrong passwords for the admin gave ten 401s, then ten 429s with `Retry-After`. The cooling-down account's reply was byte-for-byte the same as an unknown account's.

Decisions taken on the owner's behalf:

- The per-user API limit keeps its current default of 600 a minute (the plan suggested 300).
- Any Traccar server already configured with `?token=` in its forwarding address must move the token to `forward.header` (`X-VMS-Token: …`); until then its positions are refused.
- Latency of the limiter on Atlas was not measured (this work does not touch the live database). Each request now makes two small extra database calls (the limiter and the membership version).
- Failed sign-in records are kept 90 days.

## Phase 3: money and race conditions (done 2026-12-14)

What changed:

1. **A trip can be on one live invoice only.** Creating an invoice now marks each of its trips with the invoice id in one atomic step, which succeeds only for a completed trip of that customer that is not already billed. The second of two invoices sent at the same moment gets 409 naming the first invoice. This also covers trips added as hand-written lines, which were not checked before, and the same trip appearing twice in one invoice. Cancelling an invoice frees its trips. New index `trips_invoice_idx`.
2. **A save that dies half-way can be retried.** A save key is now held for 90 seconds instead of a day. A retry after that takes over; a retry inside it still gets 409.
3. **Fuel fills join the right trip.** A chosen trip must be the same truck's and vendor's, and not cancelled or aborted (otherwise 422). The automatic match skips cancelled and aborted trips and ends a trip when it arrived.
4. **One truck, one trip at a time, enforced under load.** Assigning a truck takes a short lock on that truck inside the transaction and re-checks for another open trip. Loading from the daily board now runs in one transaction. Work queued for "after the save" is dropped when MongoDB retries a transaction, so it never runs twice.
5. **Duplicate references are refused by the database.** New unique indexes for a fuel bill number per truck (pending or approved fills), a UTR per tenant (paid advances, not imported ones) and a recovery reference per tenant. A duplicate that slips past the screens' own checks now answers 409 with a plain message instead of 500.
6. **Scoped writes cannot move or escape their tenant.** Updates may not unset or rename the tenant or vendor fields, or use pipeline stages that replace the whole record. Every update now re-applies the caller's own filter at write time; a record found but changed before the write is reported as a conflict.
7. **The Excel import does not overwrite changes made in VMS while it runs.** It remembers each record's version when it reads it; at write time a record that changed is left as it is and listed in the report as a conflict ("changed in VMS while the file was being imported"). Trip and advance numbers are now reserved by adding to the counter instead of setting it; if someone created a trip meanwhile, the import's new codes move past theirs.
8. **An accepted upload cannot be replaced.** An upload link only accepts bytes while the file is still waiting to be checked (409 after). The file's SHA-256 is stored when it is accepted, and a download whose stored bytes no longer match is refused (409).
9. **A changed bank account is flagged.** When a driver's account is replaced by a different one, the pay screen shows a warning for 7 days: when it changed, by whom, and the last four digits of the old account, asking the payer to confirm with the driver.
10. **Create forms keep one save key per attempt.** New `lib/use-attempt-key.ts`. The key is kept while the outcome is unknown (no answer, network failure, server error) so a retry cannot create a second record, and dropped after success or a refusal. Used by the trip, vehicle, driver, customer and supplier, finance entry, fuel, invoice, bill, payment, user and tenant forms, and newly by advance request and advance settlement, which sent no key before. A reused key with a changed form now says "Your earlier save may have gone through. Check the list before saving again."

How it was checked:

- `test/integration/phase3-money.test.ts` (15 tests) and `test/integration/phase3-import.test.ts` (2 tests). The two race tests run 20 rounds each, and the file was run three times in a row, all passing. Full suite 93 of 93, contracts 6 of 6, typecheck clean, lint 0 errors (17 older warnings). A unit test covers the attempt-key rules.
- With the fix switched off on purpose, the invoice race test and both import tests fail, so they catch the bug they are for. The board-load race test still passed with the truck lock switched off: today both loads also add one to the shared trip-number counter, and MongoDB lets only one of those two writes through, so the second load starts again and is refused. The truck lock keeps the rule from depending on that.
- Against the running dev server on `vms_dev`: replacing a driver's bank account returned the change warning (old account ending 3333), and saving the same account again kept it. A second upload to an accepted file's link answered 409; the download returned the same bytes; after the stored object was changed behind the app's back, the download answered 409. Two invoices sent at the same moment for TRP-2026-000001 gave 201 and 409 ("already on another invoice"); cancelling it freed the trip, which could then be billed again.
- Migration dry runs on `vms_dev`: no trip on two live invoices; no duplicates for the new unique indexes.

Decisions taken on the owner's behalf:

- Bank account changes do not need a second person's approval (plan owner decision 2, the plan's default): the change is flagged on the pay screen for 7 days instead.
- The new partial unique indexes need MongoDB 6.0 or later. If the Atlas cluster is older, creating them fails at start-up and is logged; the app still runs without them.
- Before deploying, the owner must run `npm run db:migrate -- trip-invoices` and `npm run db:migrate -- references` against the live database (dry runs; `trip-invoices --apply` writes the invoice id onto already-billed trips). I did not run them there. If `references` lists duplicates, those must be fixed by hand first, or the matching index will not be created.
- Files accepted before this change have no stored hash, so their downloads are not checked.
- The throwaway `vms_dev` database kept what the live check made: one driver's test bank account, one uploaded test file, and two cancelled test invoices.

## Phase 4: dates and money arithmetic (done 2026-12-14)

What changed:

1. **One set of date helpers.** New `packages/domain/src/dates.ts`: midnight in a time zone, month ranges, adding days and months, the last day of a month, and the calendar day of an instant in a time zone. Month-end statements, the freight check, the maintenance summary and reports use the company's own time zone from its settings. Plain "today" values on the server use India time. The scattered `+ 5.5 hours` sums are gone, except two places that write India clock times into Excel cells, which keep them on purpose.
2. **A trip at 23:00 on 31 October belongs to October.** Before, month ranges were cut at midnight UTC, which is 05:30 in India, so the last 5½ hours of a month went into the next one. This affected month-end statements and the freight check.
3. **An advance belongs to the month it was paid.** Paid advances are now counted by the day they were paid, not the day they were requested. This applies to month-end statements and workbooks, the driver statement, the six-month history and the board. Requested but unpaid advances still go by request date.
4. **Exact money sums.** One decimal module in `@vms/domain` (`decimal.ts`, exact BigInt arithmetic, half-up rounding) replaces three copies (finance, fuel and a private one in trips). Database sums use `$toDecimal`. Month-end and export totals are added in paise. Freight per tonne is rounded once: 1.005 × 1 now gives 1.01 (it gave 1.00). A freight of 0 now counts as a rate on the board.
5. **Impossible dates are refused.** One rule for a calendar day (`calendarDay`, refuses 2026-02-30) and one for a month (`calendarMonth`, refuses 2026-13, 2026-00 and 2026-1) in the shared contracts, used by the dashboard, operations, imports, rates, advances, exports and the trip-history PDF. Trip time conflicts now answer 422 with the field named, instead of 500.
6. **The trip-number year follows India's date.** A trip created at 00:10 on 1 January in India gets the new year's number.
7. **Rate card.** The matcher takes a vehicle type: when a trip's type is known, a rate for another type never applies and its own type's rate beats an untyped one; when it is not known, every rate on the lane applies, untyped first. Today no trip has a known type (see the decisions below), so in practice nothing is filtered. A newer rate now beats an older one even when the older one names the place in more words (before, the more specific place name won even if its rate was older). Editing a rate checks for a clash with another rate (409, as creating one already did). An edit can clear the vehicle type, cluster or notes by sending `null`.
8. **Reports.** The fleet and fuel-efficiency reports leave out deleted trips. The trip export leaves out rejected fuel fills. A report cut off at 5,000 rows no longer shows totals, because they would cover only the rows shown; the screen says so.
9. **Browser dates use the company's time zone.** Before, they used the laptop's. `lib/dates.ts` now gives today and an instant's calendar day in the signed-in company's zone, with India as the fallback. The finance, maintenance, fuel and import-wizard copies are gone. The finance period presets ("Last month", "This financial year", and so on) are now worked out on calendar dates. Date-and-time labels (`formatDateTime`, the board and trip dialog dates, the report fill times) are shown in the company's zone.

How it was checked:

- New tests:
  - domain `dates.test.ts` (7, including a 24-month table in three time zones and 31 October at 23:00);
  - domain `decimal.test.ts` (4, including exact sums of 10,000 amounts checked against integer paise);
  - `tripIncome` cases in `tracking.test.ts`;
  - `lane-match.test.ts` (rewritten, 5);
  - `src/lib/dates.test.ts` (3: a laptop set to New York, a company in Dubai, the finance presets on a laptop set to Sydney);
  - `test/integration/phase4-dates.test.ts` (9).
- Results: domain 88 of 88, contracts 6 of 6, web suite 107 of 107, typecheck clean, lint 0 errors (17 older warnings).
- The old browser formula, run with a New York clock at 20:00 UTC on 31 October, gives 31 October where India is already on 1 November. The new helper gives 1 November.
- Against the running dev server on `vms_dev`:
  - Months 2026-13, 2026-00 and 2026-1 and the day 2026-02-30 answered 422.
  - An advance requested on 30 November and paid on 1 December (ADV-2026-000050) is in December's statement and not in November's.
  - Clearing a typed rate's vehicle type into a duplicate answered 409 with the clash named. Notes set and then cleared with `null` came back as `null`.
  - The October fleet summary's revenue (1,622,233.82) and expenses (223,479.00) match a direct `$sum` with `$toDecimal` over the same posted entries.
- In the browser (agent-browser), started with its clock set to Samoa time, where it was still 13 December while India was on 14 December:
  - The new-invoice date defaulted to 14 December.
  - The finance page asked for `from=2026-12-01&to=2026-12-14`.
  - Finance, fuel, maintenance, imports, reports, analytics, rates and billing opened with no page or console errors.

Decisions taken on the owner's behalf:

- Showing paise (plan owner decision 4) has no default and is marked "if approved", so money is still shown in whole rupees.
- The company's time zone is used for month ranges and reports. Plain "today" values on the server use India time (`DEFAULT_TIME_ZONE`), as every current company is in India.
- Report totals for a cut-off report are hidden instead of being worked out with a second database query over the whole period. Showing them would need that second query in every report builder.
- Vehicle-type filtering is built into the matcher but not switched on for any trip. The client's rate sheet labels every lane "32ft MA", while trucks have only a general kind ("container") and a note the import writes ("32 ft MXL"). The first version of this fix read the type from that note and so stopped every client rate from applying. The Phase 5 smoke run caught it, and it was corrected before this phase was closed. To use the filter, a truck needs a rate-sheet vehicle type field (an owner and data decision).
- Kept on purpose:
  - Date-and-time input boxes (trip and fuel forms) still use the laptop's clock. They read and write in the same zone, so a value round-trips unchanged.
  - The litres tolerance check in the import wizard keeps its `$toDouble`.
  - Advances for payees who are not drivers (audit M13) are left as they are.
- October and November month-end statements made before this change may differ from fresh ones, because month edges and paid dates moved (plan owner decision 8). I did not re-run anything on the live database.
- The throwaway `vms_dev` database keeps one paid test advance of ₹101.50 (ADV-2026-000050). The two test rates were deleted.

## Phase 5: dependencies and browser security headers (done 2026-12-14, except 5.4)

What changed:

1. **Next 16.4.0 → 16.4.6** (and `eslint-config-next` to match). 16.4.0 had two critical "unauthenticated remote code execution" advisories, a server-actions denial of service and seven moderate cache and disclosure issues; 16.4.5 and later fix all of them. A patch release, so no code changes were needed.
2. **zod 4.6.5 → 4.6.7, nodemailer 10.0.16 → 10.6.7**, then `npm audit fix` without `--force` (refusing `--force`, which would downgrade exceljs to 1.7).
3. **MongoDB driver 6.21 → 7.10** in the web app. 7.8 is the first version that fixes the critical connection-string (SRV) redirect advisory; 6.22 fixes the high "timeout can expose other users' replies" one. The 7.0 upgrade notes were checked against the code: GridFS keeps the content type in `metadata` (still supported), and the project already requires Node 22.12 or later (7.x needs 20.19). The test-only in-memory server keeps its own 6.22 copy.
4. **Security headers on every response** (`next.config.ts`): `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(self)`, and in production `Strict-Transport-Security: max-age=31536000`. A **Content-Security-Policy in report-only mode** allows the map style host (from the two `NEXT_PUBLIC_MAP_STYLE_*` settings), `blob:` workers and images, `data:` images and fonts, and same-origin everything else. It refuses frames, plugins and other sites framing the app. Reports go to the new `POST /api/v1/health/csp-report`, which logs the directive, the blocked address and the page, cut at the path so tokens in query strings are never logged.
5. **zod no longer trips the policy.** zod tests once for `new Function` when its first schema is created, and policies report that test. `src/instrumentation-client.ts`, which Next runs before any app code, turns on zod's `jitless` setting in the browser. Validation is unchanged.
6. **Excel zip-bomb guard** (`infra/zip-guard.ts`, audit S20): before ExcelJS opens an uploaded workbook (import wizard, rate sheet, booking import), its zip directory is read and every part is inflated with a hard output cap. Over 500 parts or 50 MB unpacked is refused with 422 ("not a normal Excel workbook"). The cap catches files whose directory understates their sizes. No new package (Node's `zlib`).
7. **Smoke script fixes** (`scripts/api-smoke.ts`). Five checks had aged: they assumed "today" was in October 2026, when the script was written. They now use the month the script's own advance was paid, an October trip from the sheets, and a date-independent dashboard check (the warning must equal this month's freight-check differences). The script clears its throwaway database's limiter counts before its second import block, because it runs more imports in a minute than the per-user limit (10) allows a person. A failed import reply is now printed instead of crashing the script.

How it was checked:

- `test/integration/phase5-zip.test.ts` (3 tests): the three client workbooks pass; a 200 MB bomb, a file claiming 1 KB that unpacks to 80 MB, 501 parts and a fake zip are refused; a 1,000 MB bomb under 3 MB sent through `/imports/inspect` answers 422 in under a second. The bomb was not run against the unguarded code, because ExcelJS would try to unpack 1 GB.
- Full suite 109 of 109, contracts 6 of 6, domain 88 of 88, typecheck clean, lint 0 errors (17 older warnings).
- `next build` passes (service worker: 163 files precached).
- The smoke script (`api-smoke.ts`, end to end through the real router on a throwaway `vms_dev_smoke` copy): 247 of 247 on Next 16.4.6 and driver 7.10. Its first run found the Phase 4 rate-card mistake described in the Phase 4 section.
- `npm audit --omit=dev`: 19 findings (3 critical, 6 high) before, 8 (0 critical, 2 high) after. All 8 are exceljs and its own dependencies (`archiver`, `unzipper`, `glob`, `uuid`); the only fix offered downgrades exceljs to 1.7. The zip guard covers the upload path.
- Browser (agent-browser):
  - Dev server: dashboard, tracking (the map drew), geofences, board, trips, finance, reports, advances, sync and finance dashboard opened, with no policy reports. The report CSV and the Trip History PDF downloaded, and the PDF is a valid PDF 1.7.
  - Production build, started locally against `vms_dev`: sign-in and 14 pages gave zero reports after the zod fix (each page had reported zod's test before it). The service worker is active and controls the page, and the map draws.
  - Reports were proven to arrive in both modes: a script from another site, injected into the page, was reported and logged within seconds.

Decisions taken on the owner's behalf:

- **5.4 (delete `apps/api` and `packages/db`) was not done.** Owner decision 7 has no default. Those two folders hold most of the remaining development-only audit findings.
- The script rule allows inline scripts (`'unsafe-inline'`), because Next writes its own inline bootstrap scripts into the static pages. Nonces would make every page render on each request (slower, and more Vercel cost). So the policy mainly blocks scripts and connections to other sites, plugins and framing.
- The policy stays report-only. After a quiet week of reports on the deployed site, rename the header to `Content-Security-Policy` in `next.config.ts` to enforce it.
- HSTS is set without `includeSubDomains` or `preload`, because the custom domain's other subdomains are not known.
- The plan pinned no exact version for nodemailer; `npm install nodemailer@^10.1.4` took the newest 10.x (10.6.7).
- Running the production build locally needs a client-address header (Phase 2 refuses requests without one in production). For that local check only, it was started with `TRUSTED_PROXY_HEADER=host`; Vercel supplies its own header.

## Phase 6: background jobs and Vercel limits (done 2026-12-14, except the cron schedules)

Done:

1. **B6.1, the part that works on any Vercel plan:**
   - **Lease:** every job run takes a lease in `job_locks` (it expires by itself), so the same job never runs twice at once, even on two servers. The second run answers "skipped".
   - **Time budget:** each run gets 45 seconds. The telemetry queue, the outbox relay, the notification dispatcher and the alert scan stop at that deadline and leave the rest for the next run. The alert scan starts each run at a different company, so one that runs out of time never starves the last ones.
   - **Failures visible:** a job that throws is logged and reported as "failed" without stopping the other jobs. The cron route then answers 500 with the failed job names, so Vercel's cron log shows it.
   - **Notifications sent in time:** the "send notifications now" kick after a new alert runs through Next's `after()`, so Vercel does not freeze it once the reply has gone.
2. **B6.2, fuel and expense imports saved in parts:**
   - A commit of fuel or expenses is logged in `import_runs` as `running` first, with what a resume needs (mapping, selected rows, fleet). Each request saves rows for at most 40 seconds (Vercel stops a request at 60), recording every group of 50 rows on the run, then answers `running` with `progress`. The wizard sends the file again with `runId` until the import is done, and shows "Saved N of M rows".
   - Rows are looked up per group of 50 (three queries for fuel, one for expenses) instead of up to three queries per row, so the preview of a 5,000-row sheet is fast too.
   - Fills carry `importBatchId`, so undoing a fuel import withdraws them (see B6.3).
   - **Browser closed mid-import:** the run stays `running` ("Stopped part-way" under Import history). Uploading the same file again shows "An import of this file stopped part-way" with **Resume import**; a fresh import of that file is refused until it is resumed or undone (unique index `import_runs_running_uq`).
   - **Two tabs at once:** a part holds the run with a 90-second lease. A second tab gets 409, and a part that lost its lease stops before recording anything, so no row is counted twice. A row saved by a part that died before recording it is recognised by its id and reported as saved.
   - **Lost responses and 429:** the wizard retries a part on 429, 5xx and network errors (5, 10, 20, 30, 60 seconds); the run id makes a resend continue, never duplicate.
   - Every part saves at least one group, so a slow workbook parse can never stall an import.
3. **B6.3, undo in bulk:**
   - Finance postings are reversed with one `insertMany` of the negated rows and one bulk write of the links (`financeService.reverseMany`), sharing the row builder with the single reversal. An entry reversed meanwhile fails the whole undo, so nothing is reversed twice.
   - Vehicle and driver "still in use" checks, and the vehicle status recompute, are three `distinct` queries and a few `updateMany` calls instead of three counts per record.
   - **Fuel imports can now be undone:** fills are withdrawn and marked rejected (so their bill numbers are free and the corrected file can be imported), their postings are reversed, a sensor refill they explained is open again, and a "bill without refill" raised for them is explained. A fill edited, approved or rejected since blocks the undo, and the blocker names the truck, date and litres.
4. **B6.4, lighter shared counters:**
   - A write that touches many records reserves its block of sync sequence numbers with one counter call per company and writes the log with one `insertMany`. A bulk update of 500 trips now makes 1 counter call instead of 500.
   - The scoped `updateOne` takes the row after the write from the write itself (`findOneAndUpdate`), so a synced update is one read and one write instead of read, write, read.
5. **B6.5, GPS distance and the alert scan:**
   - **Distance kept as positions arrive:** the telemetry consumer adds each batch's "ok" positions to every open trip segment of the vehicle (`tracking/distance.ts`). Trip completion and vehicle swaps read that running total plus the few positions stored since, instead of loading the whole track inside the transaction. A segment without a total (opened before this change) or closed at a time before positions it already counted is recounted, streamed, never loaded whole. The running total is exactly the one-pass total (`extendDrivenDistance` in `@vms/domain`).
   - **Bounded track:** the trip track and the vehicle history stream the positions and keep the first of each equal time bucket plus the last position, at most about 2,000, with the distance over all of them. Each vehicle segment counts on its own, so the hop between two vehicles of a swapped trip is no longer counted as driven.
   - **Overdue-invoice scan:** it loads only open invoices (`issued`, `partially_paid`) and resolves alerts only for invoices that still have an open alert and have since been paid, cancelled or removed. Customer lookups use a map.
6. **B6.6, housekeeping:**
   - Published outbox events and processed-event records are removed after 30 days (TTL indexes); unpublished events are kept.
   - The duplicate "unbilled refills" job is removed. The plan said to keep the fuel module's copy, but it was the other way round: the tracking module's copy sets `updatedAt` and obeys the housekeeping switch, so that one was kept and the fuel module's copy deleted.

How it was checked:

- `test/integration/phase6-jobs.test.ts` (7 tests): leases, simultaneous runs, budget, 500 on failure, 404 and 403 on the cron route, telemetry deadline, overdue-invoice alert raised and resolved, 500-trip bulk update with one counter call and no sequence gaps.
- `test/integration/phase6-imports.test.ts` (6 tests):
  - a 120-row fuel sheet stops after the first part at 100 of 120; the preview of the same file names the unfinished run; a fresh import of it is refused (409); a different file cannot resume it (409); the resume finishes with 120 created; a finished run cannot be resumed (409);
  - undo withdraws all 120 fills, reverses every posting (each posting plus its reversal is 0), refuses a second undo (409), and the same file can then be imported again (120 created);
  - a fill changed after the import blocks the undo and the blocker names the truck;
  - a run held by another tab answers 409, and once free the resume saves the rest with 110 fills in total, none twice;
  - a scoped `updateOne` reads the row once and still writes the change log;
  - the segment distance kept over three telemetry batches (with drift and a jump) equals one pass over the stored points; a segment closed before its last counted position is recounted;
  - a 5,000-point track thinned to 500 keeps the last position and the full distance.
- `packages/domain` test: feeding positions in two batches at every cut point gives exactly the one-pass distance.
- Mutation checks: with the lease condition removed from the resume, the "another tab" test fails; with the one-write `updateOne` switched off, the `updateOne` test fails.
- Full web suite 122 of 122 (15 files), typecheck clean, lint 0 errors (17 older warnings).
- Smoke script against the throwaway database: 247 of 247 passed (log: `PASS` lines only, "all checks passed").
- Live on the throwaway dev server (port 3107, `vms_dev`), with a generated `CRON_SECRET` passed in the environment and never printed:
  - `POST /api/v1/internal/cron/all` with the secret answered 200 in 2.7 s with all 8 jobs "ran";
  - a wrong secret and no secret both answered 403;
  - two calls at the same moment: every job "ran" in one and "skipped" in the other, except the three that finished before the second call reached them (they ran once in each, one after the other).

Decisions taken:

- **Parts are time-boxed (40 s), not 300 rows.** A fixed row count is either too slow on Atlas or too many requests locally (the import throttle allows 10 a minute); a time box gives the fewest requests that fit Vercel's 60-second limit.
- **Fuel rows still go through `fuelService.create` one by one,** not `insertMany` plus one posting batch. Each fill needs the trip under way, the duplicate guard, flags, the tank check and sensor refill matching; copying those into a bulk path would give two sets of fuel rules. Parts make the time limit safe; the per-row lookups are batched.
- **Undo runs in one transaction with bulk writes,** not in resumable chunks above 1,000 records. With bulk writes a 5,000-record undo fits in one transaction, which is atomic (nothing is ever half undone or reversed twice) and needs no resume state.
- **One audit entry per undo** (with counts) instead of one per reversed posting; every reversal row links its original through `reversesId`.
- **A withdrawn imported fill is also marked rejected,** so the existing unique bill index (`fuel_tx_bill_uq`, live for pending and approved) frees the bill. Changing that index's filter instead would have made its creation fail on existing databases.
- **Fill ids include the import batch.** A resend of the same batch finds its own fills; the same file imported again after an undo gets new records, while fills already in VMS are still caught by bill number and by truck, time and litres.
- **Expenses are not undoable** (unchanged): they are corrected on their own pages, as before. Their import is still saved in parts and resumable.

Not done:

- **B6.1 schedules:** `vercel.json` still runs everything once a day. Every-minute crons need Vercel Pro (owner decision 3); on Hobby a deploy with them is refused. Once the plan is known, either add per-job crons (Pro) or point an external scheduler at `/api/v1/internal/cron/:job` with `CRON_SECRET`.
- The expenses import in parts has no test of its own; it uses the same part runner as fuel, which is tested.

## Phase 7: query performance and API tidy-up (done 2026-12-14)

Done:

1. **7.1, indexes** (each module's `collections.ts`):
   - trips: by status and completion time, by import batch, and one partial index per "moved today" time (dispatched, started, arrived, completed), so the board overview's `$or` uses an index per branch; by customer, status and completion time for unbilled trips;
   - finance entries: by trip, by import batch, by source;
   - fuel fills: by bill number, by trip, by import batch;
   - driver advances: by paid date, by vehicle, by import batch;
   - trip stops: by kind and name (places list, lane costs); lane rates: by last change (freight check cache key).
2. **7.2, the trips list walks an index.** The list's two sort keys are stored on every trip: `sortAt` (planned departure, else created) and `historyAt` (completed, else cancelled, else planned departure, else created), with indexes `trips_sort_idx` and `trips_history_idx`. The list is now a `find` with sort and limit on them instead of an aggregation that computed the key for every trip of the company. The cursor format is unchanged.
   - **How the keys stay right:** a collection can declare `derived` fields (`core/mongo.ts`). Every write through `col()`/`sys()` whose update touches an input (and every insert) re-applies them in the same transaction. The seed and Excel importer, which write around that layer, apply them too (`seed/db.ts`, and the importer's bulk flush and single inserts).
   - **Old rows:** the first cold start after the deploy fills the fields on every trip that lacks them (the index signature changes, so this runs once). No migration for the owner to run.
3. **7.3, utilization only reads trips under way in the period.** The dashboard's busy-days, the analytics utilization and the vehicle utilization report all add "not ended before the period starts" to the query (they loaded every trip that ever started before the period's end). Busy days are filled per trip over its own days (`busyDays` in `reports/shared.ts`) instead of testing every trip on every day.
4. **7.4, route names stored on the trip.**
   - Trips keep `originName` and `destinationName` (first and last stop), written on create, on a stop change and by the importer; `route` ("ORIGIN → DESTINATION") is derived and indexed.
   - The dashboard's route filter is one indexed query (it loaded every trip of the company and then all their stops), and its route options are one `$group`.
   - Existing trips get their names from their stops once, on the first cold start (`backfill` hook, idempotent, a single `$merge`).
   - The places list (used by every create-trip dialog through lane costs) is kept 60 seconds per caller's scope.
5. **7.5, freight check cache:** `ratesService.check(month)` is kept 60 seconds per scope and month. The key includes the time of the latest rate change, so a rate saved shows at once; trips changed within the minute show within the minute.
6. **7.6, small items:**
   - fuel efficiency runs its eight aggregations at once (they ran one after another);
   - the importer's "amend a row inserted in this import" is a map lookup, not a scan of every pending row;
   - the board says "showing the first 2,000 vehicles" when more exist (`truncated` in the answer);
   - lane costs find the latest time with a loop (`Math.max(...)` over thousands of values overflows the stack).
7. **7.7, API tidy-up:**
   - **405:** a path that exists with another method answers 405 `method_not_allowed` with an `Allow` header (it was 404).
   - **Deprecated aliases:** a route can be marked `deprecated`; its answers carry `Deprecation: true` and `Link: <successor>; rel="successor-version"`. Marked: `GET`/`PUT /advances/limits` (use `/advances/settings`, whose `limits` is the same data; the app now reads the settings only) and `POST /devices/:id/remove`.
   - **Device removal:** `DELETE /devices/:id/installation` ends the device's installation; the Vehicle 360 page uses it. The old `POST …/remove` still works for one release.
   - **Rate card paged:** `GET /rates` answers `{ items, nextCursor }` (default 50, at most 200, sorted by origin, destination, newest first). With `on`, the rate in force per lane is picked in the database, so paging stays exact. The rate card page loads 200 at a time with "Load more".
   - **Unbilled trips:** the query skips trips that carry a live invoice and reads the rest in batches of 500 until 500 unbilled are found (it loaded every completed trip of the customer and then sliced).

How it was checked:

- `test/integration/phase7-queries.test.ts` (11 tests):
  - 420 trips written without the new fields (60 sharing each departure time) are filled on a cold start, then paged with odd page sizes in both views: each trip exactly once, in order; a second start does nothing; a bad cursor answers 422;
  - a trip's keys and route follow its create and its stop and time changes (no departure: creation time);
  - busy days over a 5-day window: a trip spanning days marks each, a trip ending on day 2 counts days 1 to 2, a trip with no start counts nowhere;
  - the freight check is computed once for two calls, again after a rate is saved, and again for a vendor-scoped user;
  - 405 with `Allow: POST` and `Allow: GET, PUT`, 404 for an unknown path;
  - deprecation headers on `/advances/limits` only, and its data equals the settings' limits;
  - device removal by DELETE (409 when not installed, 200, 403 for a viewer) and by the old POST (200 with the deprecation header);
  - the rate card paged two at a time in lane order, one rate per lane with a date, 422 for a bad cursor and for limit 500;
  - unbilled trips: a trip with a live invoice, a trip on a live invoice line only (billed before trips kept the invoice) and a trip on a cancelled invoice; then 520 more with 10 billed: exactly 500 come back, none billed.
- Mutation checks: with the cursor tie-break removed, the paging test fails; with the freight check cache bypassed, the cache test fails; with `invoiceId: null` removed, the unbilled test fails.
- Full web suite 133 of 133 (16 files), typecheck clean, lint 0 errors (17 older warnings).
- Smoke script: the first run failed (`GET /trips?view=all` threw: trips imported by the Excel importer had no `historyAt`, because its bulk flush wrote around the derived-field step). After the importer fix: 247 of 247 passed, "all checks passed".
- Live on the throwaway dev server (port 3107, `vms_dev`, restarted for the contract change):
  - the cold start filled `sortAt`, `historyAt`, `route` and the stop names on all 78 trips (none missing afterwards);
  - `GET /trips?view=history` answers in order; `view=all` pages 50 then 28 (78);
  - `GET /auth/login` answers 405 with `allow: POST`; `GET /advances/limits` carries `deprecation: true` and the successor link;
  - `/dashboard/money` lists 40 routes for October; filtering the fleet dashboard by "TVT → PUZHAL" gives 5 trips, the same as the database.

Decisions taken:

- **Trip search stays "contains", not "starts with".** Trip codes are searched by their number (the end of the code), so a prefix search would break the way people search; the sort is what was slow, and that is fixed.
- **Stored fields are filled automatically on the first cold start** instead of by a migration command, because they are recomputable and idempotent, and a missing field would break the list.
- **The new device route is `DELETE /devices/:id/installation`,** not `DELETE /devices/:id` as the plan wrote: the call removes the device from its vehicle, it does not delete the device, and `/devices/:id` already has `PATCH` for the device itself.
- **Only `/advances/limits` is marked deprecated.** The other pairs the review listed are not duplicates: `/advances/:id/detail` adds settlements and history to `/advances/:id`, and `/account/advances` is the driver's account summary while `/account/advances/list` is the paged list.
- **No OpenAPI export exists,** so deprecation is signalled with the standard response headers instead.
- **Caches are per server process, 60 seconds** (like the existing access cache). On several instances a change shows within the minute.

Not done:

- Uploads stay base64 (as the plan says; the signed-URL upload is a separate task).
- The deprecated aliases are to be removed one release after every device has synced past this one.

## Phase 8: frontend data and state (done 2026-12-14, except the real-phone check)

Status: done, except the real-phone check of F8.9 (no iPhone or Android device here).

What changed:

- **Security fix found on the way (not in the plan):** every form that holds a secret (the three sign-in forms, reset password, and the three on Settings → Security) now has `method="post"`. Before the page's script loaded, pressing Sign in submitted the form as a plain GET, which put the email and password in the address bar and the server log. It happened during the Phase 0.5 screenshots on `127.0.0.1:3107` (the page's script did not load there), and the throwaway local admin password of `vms_dev` was printed in the session transcript. The two log lines were redacted, and that local password was replaced with a new random one (stored only in the session scratchpad). The live database was never involved.
- **F8.1 Session end and change of user:**
  - one query client (`lib/api/query-client.ts`); its cache is cleared on sign-out, on session expiry, and when the user or organization changes;
  - query keys of users, roles, vendors, audit and sessions now start with the organization;
  - sign-out and expiry in one tab are followed by the others (BroadcastChannel `vms-session`);
  - when a session expires with changes still queued on the device, they are kept and the sign-in page says "<name> has N unsynced change(s) on this device. Sign in again as <name> to send them."; without queued changes, that person's offline database is deleted;
  - switching organization with unsynced changes asks first.
- **F8.2 Targeted refreshes:** a sync refreshes only the query families of the record types that changed (`lib/api/keys.ts`, `familiesFor`), in this tab and the others. Report, analytics, finance-dashboard and fleet queries no longer refetch on window focus and stay fresh for 5 minutes (the fleet dashboard's 2-minute poll is gone; the operations overview keeps its 60-second poll). Paying an advance also refreshes the driver account and the dashboard; invoice and bill changes refresh the trips that show invoice state. The board's query key is shared by the board page and the new-trip dialog.
- **F8.3 Refresh failures:** only a refusal (401, 403, other 4xx) ends the session. A 5xx, a 429 or a network error keeps it: the refresh is retried after 1, 2, 5 and 10 seconds, then the app works offline and tries again later.
- **F8.4 Search boxes:** one shared hook (`lib/use-debounced.ts`): the request goes 300 ms after typing stops, clearing the box applies at once, and a word being composed with an input method (Tamil, for example) is not searched until it is finished. Used by the advances, customers, vendors, devices, rates, users, drivers, vehicles, trips and driver account pages (four separate copies removed). List requests can now be cancelled (`api(…, { signal })`), so a superseded search stops downloading; the advances list keeps showing the previous results while the new ones load.
- **F8.5 Polling long lists:** the advances list (every 60 s) and the active trips list (every 30 s) poll only while one page is loaded. With more pages loaded, the advances page shows "New or changed advances" with a Refresh button when the polled summary changes.
- **F8.6 Pickers past 200:** shared `useVehicleOptions` and `useDriverOptions` (`lib/api/queries.ts`) load the first 200 and search the server as the user types; a chosen record outside the first 200 is still shown by name; "Showing the first 200; type to search" appears when there are more. `SearchSelect` gained server search, a footnote, `disabled` and `aria-describedby`. Moved to it: the advance form (vehicle and driver), the trip assign/swap dialog (vehicle and driver), assign driver to vehicle, the new-trip dialog's driver, the maintenance vehicle picker, record fuel, finance entry, bill, alert target, alert rule, and the report vehicle filter. Where the plain dropdown had `required`, the form now says "Choose a vehicle." before sending.
- **F8.7 Login redirect:** `lib/auth/safe-next.ts` accepts only same-origin paths. It refuses `//`, backslashes and control characters, also after decoding, and refuses the sign-in pages themselves. The app shell and the account layout keep the query string in `next`.
- **F8.8 Small state bugs:**
  - the board's saved fleet is stored per organization and person (`vms:<tenant>:<user>:board.fleet`) and falls back to the default when the saved vendor is gone;
  - the sync indicator shows "Sync failed: tap for details" in the attention style when the last sync failed;
  - the live tracking badge says "live" only after the server's first event or ping;
  - clicking a driver's name on the month-end table opens the driver once (it opened twice);
  - the Vehicle 360 tab is written to the address bar.
- **F8.9 Opening documents on iPhone:** the new tab is opened at the click, before the signed link is fetched, and pointed at the file when the link arrives. If the browser refuses the tab, the file opens in the same tab. If fetching the link fails, the empty tab is closed and an error toast shows (the fuel page showed nothing before).

How it was checked:

- New tests: `lib/auth/safe-next.test.ts` (16) and `lib/api/refresh.test.ts` (4: five attempts at 0, 1, 2, 5 and 10 s through 502s with no sign-out; a network error then success; a 401 ends the session with no retry; concurrent callers share one refresh).
- Full web suite 149 of 149 (17 files), typecheck clean, lint 0 errors (17 older warnings).
- The smoke script was not rerun: Phase 8 changed no server code.
- Live on the throwaway dev server (`localhost:3107`, `vms_dev`), with agent-browser:
  - **dashboard traffic:** over 2 minutes, `dashboard/money` and `dashboard/fleet` were requested once (at load); sync pulled 4 times without causing any dashboard reload; `dashboard/operations` polled once at 60 s, as intended;
  - **refresh answering 502:** the in-page `fetch` was patched (agent-browser routes cannot set a status) so that the analytics request answered 401 and every refresh 502. Refresh was tried at 0, 1, 3, 8 and 18 s, and the user stayed signed in on the page;
  - **sign out as admin, sign in as a driver in the same tab:** the driver lands on `/account` with only their own advances, no office links in the menu, and only their own offline database on the device. Pressing Back opens the analytics page frame, whose data request is refused (403), so no figures show. Screenshots: `/private/tmp/claude-501/s/964268939975/scratchpad/p8-driver-after-admin.png` and `p8-driver-back.png` (scratchpad, not kept);
  - **search:** typing "admin" key by key into Users sent one request (`/users?search=admin`); clearing the box showed the full list from cache at once.

Decisions taken:

- **The Vehicle 360 tab is written with `window.history.replaceState`,** not `router.replace` as the plan wrote: the page already uses it to drop `?action=`, and Next's documentation integrates it with `useSearchParams`, without a server round trip.
- **All 13 vehicle and driver pickers were moved,** not only the 7 the plan counted, so no picker is left that silently stops at 200.
- **A test driver was given a sign-in email in `vms_dev`** (`driver.check@example.test`), because drivers sign in by SMS code, which is off.

Found and not fixed:

- A driver who types or goes Back to an office page (for example `/analytics`) sees that page's empty frame, because the app shell only redirects drivers away from `/dashboard`. The server refuses the data (403), so nothing leaks; redirecting every office page is a product decision.
- The live badge stays "live" for the short wait before reconnecting when the server closes the stream normally (as before).

Not done:

- F8.9 on a real iPhone (Safari) and Android phone (Chrome): needs a device.

## Phase 9: frontend states, reuse and edge-case UI (done 2026-12-14)

What changed:

- **9.1 Failed loads are shown.** New `components/common/query-error.tsx` (`QueryError`): in the look of the existing empty states it says "You don't have access" (403), "Not found" (404) or "<what> could not load" with the server's message and "Try again" (anything else). An error branch now comes before the loading branch on 33 screens or sections that showed a skeleton or nothing when the request failed: driver account, users, customers, vendors, suppliers, drivers (list and detail), vehicles, Vehicle 360 trips, trips, trip view, billing (invoices, bills, payments), invoice view, finance entries and P&L, fuel (records and tolls), alerts, alert settings (rules and recipients), branches, organizations, imports (history and batch), audit log, live tracking, reports catalog, devices, documents (page and vehicle panel), vehicle alert rules, notifications, maintenance (plans, work orders, history), and the dashboard figures (one notice instead of empty tiles). A data refresh that fails while data is on screen keeps the data. The vehicle and driver pickers say "Could not load the list: …" instead of "Nothing matches".
  The plan named the component `<QueryState>` wrapping each screen; it is an error branch in each existing ternary instead, so no screen's loading or empty markup moved.
- **9.2 Sample fuel report (owner decision 5, default taken: keep it, marked).** The sample already carried a "SAMPLE DATA" ribbon and showed times in the organization's timezone; the Copy and WhatsApp bunk messages are now hidden while the sample is shown. The report's driver filter now searches the server (it stopped at 200), and so do the dashboard's vehicle and driver filters.
- **9.3 Shared pieces, same markup:** `FormError` (in `common/field.tsx`) replaces 13 copies of the error banner (one of them gained `role="alert"`); `USER_STATUS` joins the status maps in `common/status.tsx` and `StatusPill` gained `marker` ("icon", "dot" or "none") so the users and vehicles pages use it instead of their own `StatusBadge`; `DataTable` (in `common/page.tsx`) is used by the customers, devices and organizations tables.
- **9.4 One form approach:** the bill and finance-entry dialogs use `useFormState` (field errors and the form error as before). The payment dialog keeps its single error line, because it shows no field errors.
- **9.5 Accessible tabs:** `components/common/tabs.tsx`: `UnderlineTabs` (one tab in the Tab order, Left/Right/Home/End move and select, disabled tabs skipped, `aria-controls`) and `TabPanel` (`role="tabpanel"`, `aria-labelledby`). Used by the 9 tab rows (alert settings, rates, fuel, imports, advances, Vehicle 360, finance, billing, devices). The sign-in method switch and the import-wizard row filter use the same keyboard handler (`onTabListKeyDown`).
- **9.6 Large files split (pure moves):** billing → `components/finance/billing/{shared,invoices,bills,payments,gst}.tsx` (page 941 → 90 lines); reports → `components/reports/report-runner.tsx` (683 → 96); Vehicle 360 → `components/fleet/vehicle-360-tabs.tsx` (624 → 217); trips → `components/trips/board-row.tsx` (574 → 271); alert settings → `components/alerts/settings/{rules,destinations,channels,delivery-log}.tsx` (553 → 45). Only the declarations moved, plus an `export`; imports that span several lines in those pages are now on one line each.
- **9.7 Stable row keys:** trip stops, work-order lines and custom alert conditions get an id when the row is added (`rowKey()` in `lib/utils.ts`), so removing a middle row no longer moves typed text into the wrong row.

How it was checked:

- Typecheck clean, lint 0 errors (17 older warnings), full web suite 153 of 153 (18 files).
- Pure-move check for 9.6 (a script compared every top-level declaration of the five original files with the new files): 18, 16, 16, 10 and 14 declarations, each found once and unchanged apart from `export`.
- Screenshot comparison with the phase 0.5 baseline (`docs/audit/baseline/`, dashboard, board, trips, advances, vehicles, billing at 1440, 768 and 390 px, same viewport sizes): 17 of 18 identical pixel for pixel; the dashboard at 1440 px differs in one 86 × 116 px box, the anti-aliasing of the animated "working now" gauge. The tab rows on advances and billing, the vehicle status badges and the board render unchanged.
- Live, agent-browser on `localhost:3107`:
  - billing tabs by keyboard: focus on "Invoices", Right selects "Supplier bills" (address `?tab=bills`, focus moves with it, only that tab has `tabIndex` 0, the panel is labelled by it), End selects "GST & ageing", Right wraps to "Invoices";
  - forced failures (in-page `fetch` patch): Users answering 500 shows "Users could not load · Something went wrong on the server. · Try again" inside the users card; Audit log answering 403 shows "You don't have access".

Decisions taken:

- **The sample fuel report stays,** with its ribbon and without the send-to-bunk messages (decision 5 default).
- **`QueryError` is a separate client file,** not part of `common/page.tsx` as the plan said, because `page.tsx` has no `"use client"` and the error block has a click handler.
- **Not every table moved to `DataTable`:** the plan asked for "the simplest tables first"; the rest have custom headers or row layouts and can follow when they are touched.

Not done:

- The pages that were split were not split into one pull request per file (nothing is committed in this work; the owner decides the commits).

## Phase 10: hygiene and documentation (done 2026-12-14, except maker-checker)

What changed:

- **10.1 One copy of the shared helpers.** `nextTenantCounter` lives in `server/core/counters.ts`; the four copies in trips, advances, billing and maintenance are gone. The kept version is billing's: one atomic `$inc` with upsert on the raw collection, inside the caller's transaction. The other three went through `sys()`, whose `findOneAndUpdate` reads first and then writes (two round trips). `todayIST()` is in `@vms/domain` (it replaces four local copies and four direct `todayIn(DEFAULT_TIME_ZONE)` calls). The hand-written `+05:30` midnights in the dashboard, Vehicle 360 and the advances export use `zonedMidnight` (the same instants in India, which has no daylight saving; checked below).
- **10.2 `tx()` convention** written in `src/server/PORTING.md`: every write path inside `tx()`, a read inside only when the write depends on it, plain reads outside, nothing outside the database inside, counters in the same `tx()` as the insert.
- **10.3 Lint warnings: 0.** The unused imports are removed. The remaining warnings were all `const { version: _v, ...patch } = input`, where naming the field is how it is left out of the patch: removing those variables would put `version` into the update. ESLint's `ignoreRestSiblings` option is turned on for that pattern instead. `public/vendor/` (a git-ignored copy of the MapLibre worker) is added to the lint ignores; linting the whole app had reported 1,082 warnings in that minified file.
- **10.4 README rewritten** from `CLAUDE.md` for the Next.js and MongoDB app (layout, local run, checks, migrations, deployment, documents). `docs/architecture.md` is marked historical. The old demo password is out of the code: the root `.env.example` no longer holds it, and the old e2e helpers and the GPS simulator now require `SEED_PASSWORD` and stop with a clear message without it.
- **10.5 CI rewritten** (`.github/workflows/ci.yml`). The old file built, migrated and started the retired `apps/api` and `packages/db`, so it could not pass. Now there are three jobs: lint, typecheck, unit tests and build; the integration tests on `mongodb-memory-server` (binary cached); and `npm audit --omit=dev --audit-level=high` plus gitleaks as failing steps. The old Playwright and container-image jobs depended on the retired API and are removed; the Playwright suites need a seeded running app and are run by hand (`e2e/mrf.spec.ts`).
- **10.5 Audit gate passes.** It failed on the two high `unzipper` findings (Zip Slip, through exceljs). A root `overrides` entry pins `unzipper` to the fixed 0.12.5. The app never calls exceljs's streaming reader, the only code that loads `unzipper`. The lockfile change is limited to `unzipper` and its own old dependencies, 17 packages removed and 3 added. `npm ls` reports the override as "invalid" because exceljs asks for `^0.10.11`; `npm ci` installs it without complaint. Six moderate findings remain (exceljs's `glob`, `uuid` and `archiver`; the only fix offered downgrades exceljs to 1.7).
- **10.7 Keyed audit chain (S25).** With `AUDIT_HMAC_KEY` set (32+ characters, environment only), new audit rows are hashed with HMAC-SHA256 and marked `alg: "hmac-sha256"`; the algorithm is part of the hash. Older rows keep verifying as plain SHA-256. `verifyChain` now checks:
  - each row's link and hash;
  - an unkeyed row after a keyed one, counted as tampering;
  - the chain head against the last row, so deleting the newest rows is caught;
  - only rows up to the head read at the start, so rows appended during the walk do not raise a false alarm.
  It walks a cursor rather than loading the whole chain, and stops at the job's time limit. Without the key, keyed rows are reported as "unverifiable" and never as intact. The weekly job `audit-chain-verify` is offered every run (hourly in process, daily by Vercel Cron) and checks every chain once the last clean check is 7 days old. Each run is recorded in `audit_verifications`. A broken or unverifiable chain fails the job (cron answers 500) and is checked again on every run until fixed. `env:init` generates the key and `.env.example` documents it.

How it was checked:

- Typecheck clean; lint 0 problems at the repository level (`npm run lint`); tests: 109 in the shared packages, 63 unit and 94 integration in the web app, all passing (the new `phase10-audit-chain.test.ts`, 4 tests: keyed rows verify; a changed row, a downgraded row and deleted newest rows are each found at the right seq; keyed rows without the key are "unverifiable" and an older unkeyed row followed by a keyed row verifies; the job records a clean check, skips within the week, fails twice on a broken chain and passes again once it is repaired).
- `npm audit --omit=dev --audit-level=high`: exit 0 (6 moderate). `npm ci` on a clean copy of the workspace with the new lockfile: exit 0, `unzipper` 0.12.5. The exact `unzipper.Parse({ forceStream: true })` call exceljs makes, run on an exceljs-written file, gives the same 16 entries on 0.10.14 and 0.12.5. exceljs's own streaming reader fails on such a file with both versions (a known exceljs limit), and `xlsx.load` reads it.
- `zonedMidnight(day, Asia/Kolkata)` equals `new Date(day + "T00:00:00+05:30")`, and the export's end bound equals the old `+ 1 day`, on 2026-01-01, 2026-03-31, 2026-12-14 and 2027-02-28. `todayIST` at 18:31 UTC on 14 December gives 2026-12-15 (00:01 in India).
- Live, on the throwaway `vms_dev` with `AUDIT_HMAC_KEY` set (dev server on port 3107):
  - admin sign-in 200;
  - operations dashboard and Vehicle 360 200;
  - advances export 1 to 14 December 200 (xlsx, 7,246 bytes); a reversed range gives 422;
  - a new advance got number ADV-2026-000051 (counter `advance:2026` = 51, one after the earlier 50);
  - `POST /internal/cron/audit-chain-verify` 200 "ran": one `audit_verifications` row (ok, keyed, one chain, 43 rows, 41 older SHA-256 rows followed by keyed ones). A second call 200 added no row (within the week). A wrong secret gives 403.

Decisions taken:

- **`AUDIT_HMAC_KEY` is optional,** not required in production. Making it required would stop the live app from starting until the owner sets it. Without it the chain stays plain SHA-256 and the job logs a warning in production.
- **The key can never change.** Rotating it is not supported: rows written with the old key would read as broken. Supporting rotation needs a key id on each row.
- **Older rows stay as they are.** The live audit log keeps its SHA-256 rows; rewriting them under the key would be a live data migration.
- **ESLint's `ignoreRestSiblings` instead of renaming,** as explained in 10.3.
- **Transitive pin of `unzipper`** through `overrides`, rather than waiting for exceljs.
- **CI keeps no Playwright or image jobs,** as explained in 10.5.

Not done:

- **10.6 Maker-checker (S30).** Owner decision 3 has no default; nothing was built.
- **One limit of the keyed chain.** Someone with database access could rewrite every row from the first keyed row onward as plain SHA-256 rows. Only an outside record of when the key was set would catch that, for example a deploy log or an `AUDIT_HMAC_SINCE` setting.
- **Long chains.** A chain too long for one run's 45-second budget is re-walked from the start each run (marked as a `shortcut:` comment in `modules/audit/jobs.ts`).
- **Setting the key is the owner's job.** Production gets the keyed chain only once the owner sets `AUDIT_HMAC_KEY` in Vercel.
