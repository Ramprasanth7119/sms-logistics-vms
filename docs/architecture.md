# VMS architecture

> **Historical document.** This describes the original NestJS + PostgreSQL design. The product now runs as one Next.js app on MongoDB (`apps/web`; see `CLAUDE.md` and `apps/web/src/server/PORTING.md`). Kept for the reasoning behind the domain rules; do not follow its setup or infrastructure sections.


Status: **Phases 1 (Foundation) and 2 (Fleet master data) implemented.** This document is the reference for every later phase.
The product specification lives in the `VMS Claude Development Package` (files 00–20); where this
document differs from the specification, the reason is recorded under [Decisions](#decisions).

## 1. System overview

```
 Clients — web (desktop/tablet), PWA, iOS/Android (Capacitor shell, Phase 10)
    │ HTTPS / WSS
 CDN + WAF ──► static web app (Next.js static export, client-rendered)
    │
 Load balancer
    ├─► api       NestJS: REST + OpenAPI, auth, domain commands, sync (Phase 3)
    ├─► realtime  NestJS WebSocket gateway (Phase 4)
    ├─► ingest    provider webhooks/pollers → normalize → queue (Phase 4)
    └─► worker    outbox relay, event consumers, schedulers, exports
    │
 PostgreSQL 16 + PostGIS · Redis · S3-compatible storage · email/SMS/WhatsApp/Telegram providers
```

A **modular monolith**: one NestJS codebase with strict domain modules, deployed as several
process roles from one container image. The web app is a static, client-rendered Next.js build:
all data comes from the API, so it can be served from a CDN, wrapped in Capacitor, and work offline.

## 2. Repository

| Path | Contents |
|---|---|
| `apps/api` | NestJS API and worker (`src/main.ts`, `src/worker.ts`), integration tests in `test/` |
| `apps/web` | Next.js 16 app (static export). `src/app/legacy/*` = old mock screens kept as design reference only |
| `packages/db` | Drizzle schema, SQL migrations (incl. RLS), migration/seed CLIs |
| `packages/contracts` | zod request/response schemas shared by API and web |
| `packages/permissions` | permission catalog and system roles (source of truth, synced to the DB) |
| `packages/domain` | pure domain logic shared by client and server (money, ids; trip state machine etc. later) |
| `infra/docker` | local stack: PostGIS, Redis, SeaweedFS (S3), Mailpit |
| `.github/workflows` | CI: lint, type-check, tests, build, audit, secret scan, E2E, image build + scan |

Module dependency direction (higher layers react to lower ones only through domain events):

```
L5  Reports/Analytics · Alerts → Notifications
L4  Finance (transactions, invoices, bills, payments, ledger, P&L, GST)
L3  Fuel · Maintenance · Compliance
L2  Trips · Telemetry / Vehicle state · Geofences
L1  Org (tenant, vendor, user) · Customer/Contract · Supplier · Vehicle · Driver · Devices · Documents
L0  Platform: config · db/tenancy · auth · RBAC · audit · outbox · files · sync core
```

## 3. Multi-tenancy and data isolation

Shared database and schema; every tenant-owned row has `tenant_id`. Isolation is enforced in three
independent layers:

1. **Application**: tenant and vendor come only from the access token, never from URLs or bodies.
2. **PostgreSQL row-level security** on every tenant table. The API connects as a login role that
   acts as `vms_app` (no `BYPASSRLS`). Each request runs in a transaction that sets
   `app.tenant_id`, `app.user_id`, `app.scope` and `app.vendor_ids` with `SET LOCAL` semantics
   (`DatabaseService.tx()`), and policies filter on them. With no context, queries return nothing.
3. **Composite foreign keys** `(tenant_id, id)` so a row can never reference another tenant's row.

Vendor scope: a membership is `tenant` (all vendors), `vendor` (listed vendors) or `self`
(drivers: own records, within their vendor). RLS enforces the vendor list; ownership rules are in services.

Global identity tables (`users`, `sessions`, tokens, MFA) carry no tenant data and are reached only
by the auth service. A test asserts that every table with `tenant_id` has RLS enabled.

Workers connect as `vms_worker`, which has narrow grants and explicit policies (outbox, housekeeping).

## 4. Authentication and authorization

- Email + password (argon2id), lockout after 5 failures for 15 minutes, per-IP rate limits
  (`AUTH_RATE_LIMIT_PER_MINUTE`, default 30 — kept moderate because users share NAT/carrier IPs).
- Phone OTP for drivers: 6 digits, 5 minutes, 5 attempts, 3 sends per 10 minutes per number,
  no account enumeration.
- TOTP MFA with 10 single-use recovery codes, replay protection, secrets encrypted with AES-256-GCM.
  Required for Tenant Admin, Finance Manager and Platform Admin when `MFA_ENFORCEMENT=true`
  (mandatory in production): until enrolled, only MFA setup is reachable.
- Access token: EdDSA JWT, 15 minutes, bound to a session. Every request checks the session is
  live, so revocation is immediate. Refresh token: opaque, rotated on every use, stored hashed;
  reuse of a consumed token revokes the whole session. Web keeps it in an httpOnly
  `SameSite=Strict` cookie (CSRF: custom header + Origin allowlist); mobile sends it in the body.
- RBAC: permissions in `packages/permissions`, synced to the DB after every migration. Guards fail
  closed: a route without `@Public`, `@Authenticated`, `@PlatformOnly` or `@RequirePermissions` is
  denied, and a test checks every route declares one. Granting access cannot escalate: a role is
  assignable only if the actor holds all its permissions, and vendor-scoped actors can grant only
  within their vendors.
- Platform admins manage tenants but cannot read tenant business data.

## 5. Audit, events, idempotency

- `audit_logs` is append-only (trigger + grants) and hash-chained per tenant;
  `audit_verify_chain(tenant)` reports the first tampered row. Secrets are redacted from snapshots.
- Domain events are written to `event_outbox` in the same transaction as the change; the worker
  relays them to BullMQ (`FOR UPDATE SKIP LOCKED`, job id = event id) and consumers record processed
  ids for exactly-once handling.
- Mutating requests accept `Idempotency-Key`; retries get the stored response, a different body
  with the same key is rejected. Phase 3 reuses this for offline sync.
- Errors are RFC 9457 `problem+json` with a stable `code` and the request's correlation id.

## 6. Data model (Phase 1)

`tenants`, `vendors`, `users`, `roles`, `permissions`, `role_permissions`, `memberships`,
`membership_vendors`, `sessions`, `refresh_tokens`, `mfa_totp`, `mfa_recovery_codes`,
`otp_challenges`, `password_tokens`, `audit_logs`, `event_outbox`, `processed_events`, `files`,
`idempotency_keys`.

Every synchronized entity carries `id` (UUIDv7, generatable offline), `tenant_id`, `version`,
`created_at/by`, `updated_at/by` and `deleted_at`. Money is `NUMERIC` in the database and the
`Money` type (decimal.js) in code — never floating point.

Planned entities by phase are listed in the specification (file 14) and in the blueprint below.

## 7. Web app

- Static export (`output: "export"`): no server components fetching data, no server actions, no
  middleware. Detail pages will use query parameters (`/vehicles/view?id=…`) instead of dynamic
  segments, which static export does not allow without pre-generated ids.
- Session: access token in memory; refresh via the cookie, single-flight across tabs (Web Locks).
- Theme system (`src/styles/theme.css`, `src/lib/appearance.ts`): light/dark/system, 8 accents,
  brand or light sidebar, comfortable/compact density, effects off/subtle/glow (disabled under
  `prefers-reduced-motion` and forced colours). Preferences are per device.
- Charts use a fixed, validated categorical palette (`--series-1…8`) independent of the accent, so a
  series keeps its colour; status colours are reserved and always paired with an icon and label;
  every chart has a legend, hover tooltip and a table view.

## 8. Phases

| # | Scope | Status |
|---|---|---|
| 1 | Foundation: monorepo, schema + RLS, auth, MFA/OTP, RBAC, audit, outbox, files, users, web shell, themes, CI | **Done** |
| 2 | Vendors, customers (+sites), suppliers, branches, vehicles, drivers, assignments, devices, documents & compliance, Vehicle 360, global search | **Done** |
| 3 | Offline engine: IndexedDB (Dexie), local repository, outbox, sync push/pull, conflicts, Sync Center | **Done** |
| 4 | Trips (state machine, stops, segments, swap), GPS adapters + simulator, geofences, live map | **Done** |
| 5 | Fuel: manual/bills/sensors, calibration, mileage, anomalies, cost/km | **Done** |
| 6 | Finance: transactions, posting/ledger, invoices + GST, bills, payments, P&L, period close | **Done** |
| 7 | Alerts and notifications (in-app, Telegram, WhatsApp, email) | **Done** |
| 8 | Compliance (reminders, dashboard) and maintenance | **Done** |
| 9 | Reports and analytics | **Done** |
| 10 | Mobile packaging (Capacitor) | Next |
| 11 | Production hardening | |

## Phase 2 notes

- **Vehicle status** is stored as `lifecycle_status` (active/inactive/archived) and `operational_status`
  (available/assigned/on_trip/maintenance); telemetry status joins in Phase 4. `vehicleDisplayStatus()`
  in `packages/domain` derives the single status shown in lists.
- **Assignments**: one driver per vehicle and one vehicle per driver at any time, enforced by PostgreSQL
  exclusion constraints (`btree_gist`). The driver must belong to the vehicle's vendor and hold a valid
  licence. Devices likewise: one GPS device and one fuel sensor per vehicle, each device in one vehicle.
- **Moving a vehicle to another vendor** requires ending its driver assignment; installed devices move with
  it (the old device assignment is closed and a new one opened under the new vendor, so history stays
  vendor-scoped).
- **Documents** are versioned: renewing supersedes the current row. Renewing a driving-licence document
  updates the licence fields on the driver. Required vehicle documents: RC, insurance, PUC, fitness.
  Aadhaar numbers must not be stored (the UI warns; use a masked "ID proof").
- **Branches** (not in the specification; from the reference screens): tenant locations with an optional
  state GSTIN. Vehicles and drivers have an optional home branch.
- **Device identifiers** are unique platform-wide (provider + identifier) because telemetry is routed by them.
- Vendor admins and operators can read customers (they plan trips for them in Phase 4).

## Phase 3 notes: offline

**Server.**
- **Change capture by triggers.** Database triggers write every change to `sync_change_log`, so no code path can forget it. This covers vendors, branches, customers, suppliers, vehicles, drivers, devices and documents. Changes to assignments, device installs, customer sites and documents also mark the parent record as changed.
- **Ordering.** Sequence numbers come from a per-tenant counter row that stays locked until commit. They are therefore assigned in commit order, and a device that has seen sequence N can never later receive a change below N.
- **Visibility.** Row-level security limits each user to their own vendor's rows. The API then filters by read permission (and the driver "own records" rule) when it loads the records.
- **Deletions.** Moving a vehicle to another vendor writes a deletion for the old vendor. Soft deletes and replaced document versions also become deletions.
- **`GET /sync/pull?cursor=`.**
  - Returns the latest state of each record changed since the cursor, as the same detail shape the REST API returns.
  - A first sync (cursor 0) receives no deletions.
  - `scopeHash` identifies what the user can see: role, permissions, vendors, and for a driver their current vehicle. When it changes, the device discards its copy and syncs again from the start.
  - `resync: true` means the cursor is older than the retained log.
- **Retention (worker housekeeping, `sync_compact`).**
  - A log row is removed once a later row exists for the same record and vendor. The log therefore always holds the full current state, and new devices can still sync from 0.
  - Deletions and mutation records are kept for 90 days.
- **`POST /sync/push`.**
  - Each mutation runs in one transaction that first claims its `mutationId` in `sync_mutations`, then calls the **same service method as the REST endpoint**. The `DatabaseService.tx()` calls inside that method join the transaction through AsyncLocalStorage. Retries after a lost response, and concurrent duplicates, are therefore applied exactly once.
  - Outcomes:

    | Outcome | Meaning |
    |---|---|
    | `accepted` | The change was applied; the current record is returned |
    | `conflict` | HTTP 409; the server's current record is returned |
    | `rejected` | Validation or permission failure |
    | `blocked` | An earlier change to the same record failed in this batch |
    | `retryable` | Server error |

  - An offline driver assignment starts at the time it was made on the device, capped at the server's clock.
- **Offline commands:**
  - Editing vehicles and drivers.
  - Assigning and unassigning drivers.
  - Adding, correcting and renewing documents, including attachments chosen offline (uploaded before the change is sent).
  - Creating vehicles, drivers, vendors and users still needs a connection (registration and ID uniqueness are checked on the server).

**Client (`apps/web/src/lib/offline`).**
- **Storage.** There is one IndexedDB database per tenant and user, containing records, outbox, meta and queued files. Signing out deletes it, after a warning if unsynced changes would be lost.
- **No page-level changes.** `api()` consults the sync engine:
  - **Reads** come from the device when offline, or while local changes are waiting. In that case the queued changes are shown on top of the server records, and expiry statuses and alerts are recomputed for today's date. Screens that need the server, such as assignment history and the audit log, show "not available offline".
  - **Writes** go to the server when possible. The outbox is used when offline, or when an earlier change to the same record is still queued.
- **Sending.** One change per record goes per round, so a later edit is rebased on the version the previous one produced. Failed sends back off exponentially with jitter, up to 10 attempts. Only one tab syncs at a time (Web Locks); the others are notified through BroadcastChannel.
- **Sync Center (`/sync`).**
  - Shows what is on the device, what is queued, and conflicts as a field-by-field comparison.
  - Conflict actions: "Keep my change" (re-sent on the server's version) or "Use the server version".
  - Rejected changes can be retried or discarded.
- **Offline session.** After a successful sign-in, the profile (no credentials) is kept for 72 hours. If the server cannot be reached on load, the app opens from it. The next successful token refresh ends offline mode.
- **Service worker (`public/sw.js`).**
  - The build precaches every page, script and style, so the app opens without a connection.
  - Pages are fetched network-first with a 4 s timeout; hashed assets are served cache-first.
  - API requests are never intercepted.

## Phase 4 notes: trips, GPS, geofences, live tracking

**Trips** (`apps/api/src/modules/trips`, state machine in `packages/domain/src/trip.ts`).

- **Lifecycle:** draft → scheduled → assigned → dispatched → running → arrived → completed.
  - **Side states:** cancelled (before the start), aborted (after it), and on hold. A held trip resumes to the status it came from.
  - **Not states:** "Delayed" is computed (late departure after 30 minutes' grace, or an estimated arrival past the expected time). A vehicle swap is an event, not a state.
- **Permissions:** each action is its own route with its own permission: `trip.assign`, `trip.start`, `trip.complete`, `trip.cancel`, `trip.swap_vehicle`.
- **Drivers** see and act on only the trips they drive (`self` scope).
- **One trip under way per vehicle and per driver:** enforced by partial unique indexes over dispatched/running/arrived (and on-hold-from-those) trips. Assigning ahead of time is allowed; dispatching checks.
- **Segments:** `trip_segments` records each vehicle that ran part of a trip.
  - A swap closes the current segment (time, odometer, fuel, validated GPS distance, reason) and opens the next. It can send the replaced vehicle to maintenance.
  - The trip appears in both vehicles' histories.
- **Actual distance:** the sum of each segment's validated GPS distance when every segment has one. Otherwise the odometer readings (entered at start/complete when GPS has none).
- **Income:** recalculated on completion from the rate (fixed / per km / per tonne).
- **History:** `trip_events` is the append-only timeline (user, GPS or system) and is printed with the trip. Codes `TRP-YYYY-NNNNNN` come from a per-tenant counter.
- **Offline:** trips sync to devices: open trips plus those closed in the last 7 days, with their latest timeline entries.
  - Offline commands: `trip.create`, `trip.update`, `trip.action` (start, arrive, complete…), `trip.stop`. The action's time is when it happened on the device.
  - Assignment and vehicle swap need the server.

**GPS pipeline:** provider → adapter → normalized position → validation → store → vehicle state → geofence engine → trip engine → live updates.

- **Webhook** `POST /gps/providers/{generic|traccar|mockgps}/webhook`:
  - Authenticated by the GPS account's token (the `X-VMS-Token` header; a `?token=` in the address is refused). Only its SHA-256 is stored, and the token is shown once.
  - The tenant comes from the token, resolved by a `SECURITY DEFINER` lookup.
  - Unknown devices are reported in the response. Known positions are queued (BullMQ `telemetry`).
- **Adapters** (`modules/tracking/adapters.ts`):
  - the documented generic JSON (also for our own hardware later);
  - Traccar position forwarding (knots → km/h, metres → km);
  - the demo simulator.
  - A new provider is a new adapter.
- **Worker** (`TelemetryProcessor`):
  - One transaction per vehicle, with its state row locked. Batches for the same vehicle apply in order.
  - Runs with a tenant-scoped *system* context, so row-level security still applies and actions are audited as "system".
- **Validation** (`packages/domain/src/telemetry.ts`):
  - Dropped: invalid fixes (0,0 or out of range), impossible speeds, positions more than 2 minutes in the future, positions older than 30 days.
  - Stored but not applied to state or distance: duplicates (dropped by the primary key), late positions, and GPS jumps (over 200 km/h implied).
  - Distance ignores drift while standing.
- **Storage:** `telemetry_points` is partitioned by month (`telemetry_ensure_partitions`, retention via `TELEMETRY_RETENTION_MONTHS`, default 13).
  - `vehicle_states` holds the latest position, motion (moving/idle/stopped), connectivity and the geofences the vehicle is inside.
- **Connectivity:**
  - The worker marks vehicles *stale* or *offline* after the tenant's thresholds (`settings.tracking.staleAfterMinutes` 10 / `offlineAfterMinutes` 60) and emits `gps.device_offline`.
  - The next position emits `gps.device_online`.
  - Vehicle display status now uses telemetry: running / idle / offline.
- **Geofences** (PostGIS geography; circle or polygon; tenant-wide or per vendor):
  - Events: enter, exit (with time inside), dwell (after the geofence's minutes) and unauthorized entry (restricted zones).
  - Events link to the trip under way.
- **Trip engine:**
  - A dispatched trip starts when the vehicle leaves the pickup (inside → outside its radius, moving).
  - A running trip records arrival at and departure from waypoints, and *arrives* when the vehicle reaches the drop.
  - Completion stays manual (proof of delivery may be required later).
  - The engine runs in a savepoint: a change it cannot make never loses the positions.
- **Live map:**
  - `GET /gps/live` gives the snapshot.
  - `GET /gps/stream` gives server-sent events (Redis pub/sub from the worker), filtered by the user's vendors. The browser reads it with `fetch()` so the access token is sent, reconnects with backoff, and still refreshes every minute.
  - `GET /gps/vehicles/:id/history` returns a thinned track with validated distance.
- **Maps:** MapLibre with OpenFreeMap styles (OpenStreetMap data, no key). Override with `NEXT_PUBLIC_MAP_STYLE_LIGHT` / `_DARK`.
  - MapLibre's worker is copied to `/vendor/maplibre-gl-worker.js` at build time, because the bundled library cannot resolve it.
- **Demo:**
  - `npm run db:seed` adds 14 days of trips at the specification's rates per vendor, today's trips under way with GPS tracks, depots / customer sites / a restricted zone, and positions covering moving, idling, stale, offline and overspeed vehicles.
  - `npm run gps:simulate --workspace @vms/api` drives the fleet through the real webhook (`SIMULATOR_SPEEDUP=10` for a fast demo).

## Phase 5 notes: fuel and efficiency

- **Fuel records** (`fuel_transactions`):
  - Each record is entered by hand or from a bill (receipt photo/PDF, queued offline for drivers), or comes from a sensor.
  - The total is litres × price unless given.
  - A fill is linked to the trip under way at that time.
  - Fills the tank cannot hold (over 1.5× capacity) and fills in the future are refused.
- **Flags:** over capacity, odometer behind the last fill, odometer jump of more than 3,000 km, price more than 15 % off recent fills, and no sensor rise. These keep a fill pending for an approver (`fuel.approve`). Clean fills entered by an approver are approved straight away.
- **Sensor engine** (in the telemetry pipeline):
  - Tank level comes from the GPS/fuel sensor in percent; capacity comes from the fuel sensor device, otherwise the vehicle.
  - A rise of at least 8 % of the tank (min 20 L) within 45 minutes is a *refill*.
  - A fall of at least 5 % (min 15 L) beyond plausible consumption within 20 minutes is a *drop*, marked *stationary* when the vehicle stood still (suspected theft).
- **Reconciliation:**
  - A refill and a bill of the same vehicle within 3 hours whose litres agree within 15 % (min 15 L) are matched, whichever arrives first.
  - A refill still without a bill after 6 hours becomes *refill without bill* (worker).
  - A bill with sensor readings around it but no rise becomes *bill without refill*.
  - Anomalies are resolved as *explained* or *loss confirmed*, with a note.
- **Efficiency** (`GET /fuel/efficiency`): mileage = distance of completed trips (validated GPS or odometer) ÷ fuel filled in the period (approved or pending; rejected excluded). The report includes:
  - cost per km, litres and cost per day;
  - a vehicle ranking, with *abnormal* meaning outside half to double the typical km/l for the vehicle type;
  - a driver comparison, a daily trend, and the previous period for comparison.
- **Offline:** drivers record fuel offline (`fuel.create`). Fuel records of the last 30 days sync to users with `fuel.read`.

## Phase 6 notes: finance and GST

- **Categories** (`finance_categories`): configurable per tenant. Defaults are freight, extra km, waiting, loading and other income; fuel, toll, driver, maintenance, tyres, repairs, insurance, permits & tax, parking and miscellaneous expenses. Insurance and permits are marked *allocate*.
- **Entries** (`finance_entries`):
  - Each entry is income or expense for a vendor, optionally linked to a vehicle, trip, driver, customer or supplier.
  - Workflow: *draft → submitted → approved → posted*, or *rejected* (with a reason; the entry can be corrected and resubmitted). An approver with `finance.post` can approve and post in one step.
  - **Posted entries are immutable** (database trigger): a correction is a posted *reversal* with negated amounts, linked both ways. A reversal cannot be reversed.
  - Entries are vendor-scoped by RLS, like trips and fuel.
- **Automatic postings** (`postAutomatic`, idempotent per source):
  - trip freight income when a trip completes (accrual; the invoice bills it later);
  - fuel expense when a fill is approved;
  - bill expense (before tax) when a supplier bill is approved. Cancelling an approved bill posts a reversal.
- **Period close:** `tenants.settings.finance.closedUntil` (`finance.period_close`). Nothing can be created, posted or issued on or before it. Automatic postings that fall in a closed period move to the first open day, and reversals of closed entries are dated today.
- **Invoices** (`invoices`, `invoice_lines`):
  - A draft is created from completed trips of one customer (one line per trip at its income, SAC 9965) and/or manual lines; a trip can be on only one non-cancelled invoice.
  - GST: CGST + SGST when the billing branch GSTIN and the place of supply (the customer GSTIN state by default) are in the same state, otherwise IGST. Tax is computed per line in paise; the odd paisa of a split goes to SGST.
  - Issuing assigns `INV/<FY>/<00001>` from a per-tenant, per-financial-year counter (April–March); issued invoices cannot change. An invoice is cancelled with a reason, only while nothing has been received (credit notes come later).
  - Printable tax invoice in the web app (amount in words in the Indian system).
- **Bills and payments:** supplier bills are approved by `finance.approve`, and duplicate bill numbers per supplier are refused. Payments (received/paid) are allocated to invoices/bills (oldest first in the UI); any rest stays as an advance (`unallocated`). Paid amounts drive *partially paid / paid*.
- **Reports:**
  - `GET /finance/pnl`: P&L by vendor or vehicle from posted entries, with monthly figures and a category breakdown. In the vehicle view, vendor-level expenses are allocated to the vendor’s vehicles by distance driven in the period (equally if none). It includes margin, cost per km and profit per km.
  - `GET /finance/summary`: receivables and payables ageing (not due, 1–30, 31–60, 61–90, 90+ days) with the largest balances; GST output (CGST/SGST/IGST) against input tax for the month; cash flow per month; entries awaiting approval; trips not yet billed; the closed date.
- **Permissions:** `finance.read/create/approve/post/period_close`, `invoice.manage`, `payment.manage`. Vendor admins and operators record entries and bills for their vendor; drivers can create entries (the mobile UI comes later).

## Phase 7 notes: alerts and notifications

- **Rules** (`alert_rules`): 14 built-in alert types (GPS offline/delayed, overspeed, geofence entry/exit/dwell, trip delay, route deviation, low fuel, fuel anomaly, document expiry, maintenance due, driver events, finance) plus **custom rules** (all conditions on speed, fuel level, ignition, on-trip, motion and hour of day must hold for N seconds).
  - Hierarchy **organization → vendor → vehicle**: an override row (`parent_id`) sets only the fields it changes; parameters merge key by key (`mergeRule` in `packages/domain/src/alerts.ts`). Vendor admins manage overrides for their vendors; organization rows are tenant-scope only (RLS plus service checks).
  - Each rule has on/off, severity (info / warning / serious / critical), thresholds, channels (in-app, email, Telegram, WhatsApp), recipient roles and users, cooldown, and escalation (notify more roles if not acknowledged within N minutes).
- **Detection** (`AlertEngine`, in the same transaction as the triggering event):
  - telemetry pipeline: overspeed held for the duration, low fuel (clears 5 % above), route deviation (distance to the legs between stops), tracker events (generic `event`, Traccar `alarm`; SOS is critical), custom rules, geofence entry (restricted zones critical), exit and dwell;
  - worker `AlertScanner` every minute: GPS offline/delayed (per-vehicle thresholds), trip delays, fuel anomalies; every 30 minutes document expiry and overdue invoices; escalation.
- **Lifecycle and deduplication:** detected → open (notified) → acknowledged → resolved. One open alert per **fingerprint** (type + subject); repeats add occurrences and notify again only after the cooldown; an alert resolved within the cooldown is reopened instead of duplicated (flapping). Most alerts resolve themselves when the condition clears ("Back online", "Back under the speed limit").
- **Notifications** (`notification_deliveries`): one row per recipient and channel, sent by the worker `NotificationDispatcher` (claims due rows across organizations with `SKIP LOCKED`): queued → sent → delivered/read (provider receipts), or retrying (30 s doubling, up to 5 attempts) → failed. Permanent provider errors fail at once; unconfigured channels are recorded as *not sent*.
  - Provider adapters: email (SMTP), Telegram Bot API, WhatsApp Cloud API (approved template with two parameters; signed status webhook `/notifications/webhooks/whatsapp`), and a mock WhatsApp provider for demos. Tokens are encrypted at rest and never returned.
  - **Destinations** (`notification_targets`): Telegram chats, WhatsApp numbers and mailboxes mapped to the organization, a vendor or a vehicle, with a minimum severity.
  - **Quiet hours** (`tenants.settings.notifications`): external messages wait until the end; alerts at or above the bypass severity go anyway. In-app always arrives.
  - In-app: the bell (inbox) with a live stream `/notifications/stream`; refreshes are coalesced so a burst of alerts does not flood the API.

## Phase 8 notes: maintenance and compliance

- **Service plans** (`maintenance_plans`): every N days and/or N km (engine hours are stored for trackers that report them). Due status is whichever comes first, with reminder margins (default 7 days / 500 km); the current odometer is the larger of the vehicle record and the tracker's reading. Templates: oil and filter, full service, brakes, tyre rotation, air filter, battery check.
- **Work orders** (`work_orders`, `work_order_lines`): preventive (from a plan) or corrective, numbered `WO-00001`, with parts and labour lines, workshop, priority (urgent = off road), GST. open → in progress → completed, or cancelled (reopenable). One open work order per plan. Completing one:
  - posts the cost to finance (preventive → *maintenance*, corrective → *repairs*; source `maintenance`, idempotent), so it appears in the vehicle's P&L;
  - moves the plan's last / next service and clears its *maintenance due* alert;
  - raises the vehicle odometer if the reading is higher.
- **Tyres and batteries** (`vehicle_components`): position (FL, FR, RL1…, SPARE), serial, brand, fitted date and km, cost, condition (good / fair / worn / replace) and tread depth; one fitted item per position; removing keeps the history with age and km run.
- **Maintenance alerts:** the *maintenance due* rule (on by default) — warning when due soon, serious when overdue; per vendor / vehicle overrides as for every rule.
- **Compliance:** reminder days per organization (`tenants.settings.compliance.reminderDays`, default 30, 15, 7, 1 and the expiry day): one alert per stage, each replacing the previous one, serious once expired; renewing the document clears it. The documents page has a 120-day **expiry heatmap**, the next expiries and missing required documents.

## Phase 9 notes: reports and analytics

- **Reports** (`GET /reports`, `/reports/:key`, `/reports/:key/export`): the 19 standard reports of specification 12 — fleet summary, vehicle utilization, trip history, trip profitability, driver performance, fuel efficiency and cost, expense and income summaries, vendor and vehicle P&L, invoices, bills, payments, GPS history (one vehicle, up to 7 days), geofence events, alert history, compliance and maintenance.
  - Common filters: period (default last 30 days), vendor, vehicle, driver, customer, status, category. Results are a typed table (columns with text / number / money / percent / date types), totals and a drill-down link per row; at most 5,000 rows on screen.
  - Each report also needs the permission of its data (e.g. finance reports need `finance.read`); every query runs under the caller's row-level security, so vendor users see only their vendors.
  - **Export:** Excel / CSV (UTF-8 with BOM, formula-injection safe) needs `report.export` and is recorded in the audit log; **Print / PDF** uses the browser's print view with a report header.
- **Analytics** (`GET /analytics`): the recommended dashboard graphs — revenue / expenses / profit trend, vendor and vehicle profitability rankings, cost per km, fuel efficiency, fleet utilization (daily share of active vehicles on a trip), on-time performance (arrival within 15 minutes of the expected time), driver ranking (score: 60 % on-time, 40 % safety events per 1,000 km), route profitability matrix, compliance expiry heatmap, fuel anomaly timeline, maintenance cost trend and a profit waterfall.
- **Reconciliation:** vendor / vehicle P&L reports, the analytics totals, rankings and waterfall all come from the finance P&L calculation over posted entries; expense and income summaries sum the same entries. API tests assert that these totals agree.
- **Drill-down:** analytics vendor → vehicle P&L report for that vendor → Vehicle 360 finance tab → entries; trip rows open the trip; alert, invoice, document and work-order rows open their records.

## Additions from the reference screens (planned)

| Phase | Addition |
|---|---|
| 4 | ✔ Trip board (LR number, ETA, progress, delays), live map with vehicle card and status chips, e-way bill on trips. Gate numbers wait for the yard/warehouse scope |
| 5 | Fuel theft alerts, recent fuel entries, fuel KPIs (two charts instead of the reference's dual-axis chart) |
| 6 | Driver wallet (advances, earnings, penalties), invoice preview with LR and e-way bill, payments / GST reports / ledger tabs, Razorpay |
| 7 | Notification bell and centre, SMS and push channels |
| 9 | Branch-wise revenue and other reports |
| Settings | Integrations page: ✔ GPS providers (Phase 4); maps, GST portal, FASTag, WhatsApp, SMS later |
| ? | **Warehouse**: scope needed (stock, yards, cross-docking?) |
| 9+ | AI insights, only once backed by real history rather than placeholder numbers |

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Vendor meaning | Operating partner owning vehicles, drivers and users; separate Supplier entity (Phase 2) for payees | Spec uses "vendor" for both |
| Countries | India first; tenant has country, currency, time zone (UAE-ready) | Screenshot shows UAE/India |
| Package manager | npm workspaces + Turborepo | pnpm needs admin rights on the dev machine |
| ORM | Drizzle + hand-written SQL for RLS, triggers, functions | Transaction-scoped RLS context |
| TypeScript | 5.9 (not 7.0) | Lint/build tooling not yet compatible with the native compiler |
| Local S3 | SeaweedFS | MinIO no longer publishes public images |
| Trip states | `DELAYED` is a flag, `VEHICLE_SWAPPED` an event (Phase 4) | A trip can be running and late; a swap does not stop a trip |
| Vehicle status | three dimensions (operational, telemetry, lifecycle) (Phase 2) | Spec mixes them in one list |
| Hosting (proposed) | AWS Mumbai; RDS PostgreSQL + PostGIS with partitioned telemetry | RDS does not support TimescaleDB |

## Open questions (needed by the phase shown)

- Phase 4 (built with defaults, to confirm): which GPS provider(s) you use, and their API
  documentation (generic JSON and Traccar adapters exist); telemetry retention (13 months);
  stale/offline thresholds (10 / 60 minutes, per tenant); whether proof of delivery is required to
  complete a trip (completion is manual); automatic start on leaving the pickup and arrival at
  the drop (on).
- Phase 5 (built with defaults, to confirm): fuel sensor provider/protocol (tank level is read from the GPS feed in percent); efficiency benchmarks per vehicle type (defaults in `packages/domain/src/fuel.ts`); refill/drop thresholds.
- Phase 6 (built with defaults, to confirm): freight GST default 12 % with input credit (5 % selectable); vendor-level costs allocated by distance; trip income goes to the vehicle at completion (no split on vehicle swap); head office GSTIN when no branch is chosen. Still open: Tally/Zoho export; TDS (194C); e-invoice IRN and e-way bill generation; credit notes; driver advances.
- Phase 7 (built with defaults, to confirm): WhatsApp provider (Meta Cloud API adapter; others plug in as adapters) and the approved template; default thresholds per alert type (`BUILT_IN_RULES`); who receives each alert type by default.
- Production SMS provider for driver OTP (India requires DLT-registered templates).
