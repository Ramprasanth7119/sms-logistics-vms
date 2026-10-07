# VMS architecture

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
| 3 | Offline engine: IndexedDB (Dexie), local repository, outbox, sync push/pull, conflicts, Sync Center | Next |
| 4 | Trips (state machine, stops, segments, swap), GPS adapters + simulator, geofences, live map | |
| 5 | Fuel: manual/bills/sensors, calibration, mileage, anomalies, cost/km | |
| 6 | Finance: transactions, posting/ledger, invoices + GST, bills, payments, P&L, period close | |
| 7 | Alerts and notifications (in-app, Telegram, WhatsApp, email) | |
| 8 | Compliance (reminders, dashboard) and maintenance | |
| 9 | Reports and analytics | |
| 10 | Mobile packaging (Capacitor) | |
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

## Additions from the reference screens (planned)

| Phase | Addition |
|---|---|
| 4 | Trip "flight board" (LR number, gate, ETA, progress), live map with vehicle card, legend and status chips, e-way bill on trips |
| 5 | Fuel theft alerts, recent fuel entries, fuel KPIs (two charts instead of the reference's dual-axis chart) |
| 6 | Driver wallet (advances, earnings, penalties), invoice preview with LR and e-way bill, payments / GST reports / ledger tabs, Razorpay |
| 7 | Notification bell and centre, SMS and push channels |
| 9 | Branch-wise revenue and other reports |
| Settings | Integrations page (maps, GST portal, FASTag, WhatsApp, SMS) |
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

- Phase 4: GPS provider and API documentation; telemetry frequency and retention; stale/offline
  thresholds; is POD required to complete a trip; automatic start/arrival from geofences.
- Phase 5: fuel sensor provider/protocol; source of efficiency benchmarks.
- Phase 6: revenue split on vehicle swap; overhead allocation; GST rounding; Tally/Zoho export;
  TDS (194C); e-invoice IRN and e-way bill scope; driver advances.
- Phase 7: WhatsApp provider; quiet hours and escalation.
- Production SMS provider for driver OTP (India requires DLT-registered templates).
