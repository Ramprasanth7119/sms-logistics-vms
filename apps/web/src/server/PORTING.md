# Porting the NestJS + PostgreSQL API to the standalone Next.js + MongoDB backend

The web app (`apps/web/src/app`, `components`, `lib`) is the product and **must not change**: same screens,
same features, same requests. We replace `apps/api` (NestJS) and `packages/db` (Drizzle/PostgreSQL), plus
Redis/BullMQ/S3, with route handlers inside `apps/web` that read and write MongoDB.
**Every endpoint keeps its URL, method, permissions, status code, request schema, response JSON and error codes.**
The old code is the specification. Port it line by line. Do not redesign or simplify behaviour.

## Where things go

| Old | New |
|---|---|
| `apps/api/src/modules/<m>/<x>.service.ts` (class `XService`) | `apps/web/src/server/modules/<m>/<x>.service.ts`, class `XService`, plus `export const xService = new XService();` (lowerCamel of the class name) |
| `apps/api/src/modules/<m>/<m>.controller.ts` | `apps/web/src/server/modules/<m>/routes.ts` calling `route({...})` once per handler |
| Drizzle tables used by the module (`packages/db/src/schema/*.ts`) | `apps/web/src/server/modules/<m>/collections.ts` calling `defineCollection(...)` |
| `apps/api/src/worker/*` jobs and consumers | `registerJob(...)` (`core/scheduler.ts`) / `onDomainEvent(...)` (`core/events.ts`) in the module's `jobs.ts` |
| Module entry | `apps/web/src/server/modules/<m>/index.ts` must `import "./collections"; import "./routes";` (and `./jobs` if any). Replace the placeholder. |

Public method names and parameters of every service stay as in the old class. The only change is dropping the
`tx: Transaction` parameter, because the transaction is ambient. Other modules call your service through the
singleton (`import { vehiclesService } from "@/server/modules/fleet/vehicles.service"`) using the **old method
names**. You can code against another module's service before it is ported; it will exist with the same names.

## Core API (`apps/web/src/server/core`)

- `context.ts`: `requestContext` (same as before, plus `dataMode`), `AuthContext`, `systemAuth`, `runAsSystem(tenantId, name, fn, mode)`, `runUnauthenticated(fn, mode)`.
- `errors.ts`: `AppError`, `Errors.*`, identical to the old file.
- `mongo.ts`:
  - `tx(fn)` replaces `db.tx(fn)`. It opens one MongoDB transaction; nested `tx()` calls join it. Use it wherever the old code wrote in more than one statement. `db.runInTransaction` → `tx`.
  - **When to use `tx()` (one convention for every service):**
    - Every write path runs inside `tx()`, including a single write that must also write audit rows, sync changes or postings (they all join the ambient transaction).
    - A read goes inside the `tx()` only when the write in the same call depends on it: a version check, a status check ("only pending records can be edited"), a one-at-a-time rule, or a total the write stores. Read it inside, then write: a concurrent change aborts and retries the transaction instead of saving on stale data.
    - Plain reads (lists, details, reports, dashboards) stay outside `tx()`. A transaction there adds a round trip and holds a snapshot for nothing, and long report reads can exceed the transaction time limit.
    - Nothing outside the database happens inside `tx()` (the callback may run more than once): mail, HTTP calls and live-bus events go through `events.afterCommit()`.
    - Sequence numbers come from `nextTenantCounter()` (`core/counters.ts`) inside the same `tx()` as the insert that uses them, so a rolled-back insert gives its number back.
  - `col(name)` replaces queries that went through `db.tx()`. It is scoped to the caller's tenant/vendor like the old RLS, so **you do not add `tenantId`/`vendorId` filters for visibility**: the policy adds them. You do still set `tenantId` (and `vendorId`) on inserted documents, exactly as the old `insert().values()` did. Writes outside the scope throw `ScopeViolation` (403).
  - `sys(name)` replaces `db.global()`, `db.txAs(...)`, `{ platform: true }` and the worker role (no scoping). Use it only where the old code bypassed RLS.
  - Methods: `find(filter, opts).toArray()`, `findOne`, `countDocuments`, `distinct`, `aggregate(pipeline)` (scope `$match` is prepended), `insertOne/insertMany/insertIgnore` (= `ON CONFLICT DO NOTHING`), `updateOne/updateMany/findOneAndUpdate` (pass `{ upsert: true }` for `ON CONFLICT DO UPDATE`), `deleteOne/deleteMany`, `bulkWrite` (sys only).
  - `afterCommit(fn)` runs side effects (mail, HTTP, live push) after the transaction commits.
  - `isUniqueViolation(err)` (duplicate key 11000) and `constraintName(err)` (index name) replace `pg-errors.ts`. Name your unique indexes after the old constraint names (e.g. `vehicles_tenant_reg_uq`) so code that branches on `constraintName` keeps working.
  - `syncLog(...)` is called automatically for collections with a `sync` spec. Call it manually only for changes the old code logged by hand.
- `query.ts`: `likeRegex` (ILIKE), `found`, `assertVersion`, `bumpVersion` (use `$inc: bumpVersion`), `definedOnly`, `changes`, `idOf`, `Money`.
- `audit.ts`: `auditService.record({ action, entityType, entityId, before, after })` (no tx arg), plus `auditService.list`.
- `events.ts`: `eventsService.emit({...})` (no tx arg) writes `event_outbox` in the transaction and dispatches after commit. `onDomainEvent(name, typeFilter, handler)` registers a consumer (the old worker consumers).
- `router.ts`: `route({...})`, `setAuthGuard`, `HttpStatusError`. The header comment maps every old Nest decorator.
- `scheduler.ts`: `registerJob({ name, everyMs, includeDemo, run(mode) })`.
- `tenant-settings.ts`: `tenantSettings()`, `trackingSettings()`, `addDays()` (no tx arg).
- `crypto.ts`: same as before. `env.ts`: `env()` (same variable names, minus Postgres/Redis/S3).

## Documents

- Collection name = SQL table name (`vehicle_driver_assignments`). Field names = Drizzle property names (camelCase).
- `_id === id` = the UUIDv7 string (`uuidv7()` from `@vms/domain`). Insert sets `_id` from `id` for you. Composite-key tables use a composite string `_id` (e.g. `` `${roleId}:${permissionKey}` ``).
- Types:
  - `numeric` → **decimal string** (as Drizzle returned it). Sum with `Money`, or in pipelines with `{ $sum: { $toDecimal: "$amount" } }` then `.toString()`.
  - `date` → `"YYYY-MM-DD"` string.
  - `timestamptz` → `Date`.
  - `jsonb` → object/array.
  - `bigint`/`integer` → number.
  - Nullable columns are stored as explicit `null`, never missing (queries like `{ deletedAt: null }` rely on it).
- SQL defaults (`.default(...)`, `defaultNow()`) go into the collection's `defaults` (plus `timestamps: true` for `createdAt`/`updatedAt`). The `set_updated_at` trigger is `timestamps: true`.
- Unique constraints and indexes → `indexes` in `defineCollection`. A partial index `WHERE deleted_at IS NULL` becomes `partialFilterExpression: { deletedAt: { $type: "null" } }`.
- Exclusion constraints (one open assignment per vehicle/driver/device) → a partial unique index on an explicit flag (e.g. `{ vehicleId: 1 }` unique where `open: true`), or a check inside the same `tx()`. Keep the same error (`Errors.conflict(...)` with the old message).
- `SELECT ... FOR UPDATE` → read inside `tx()`. Conflicting concurrent writes make MongoDB abort and retry the transaction. Where the old code relied on the lock for counters/sequence numbers, use `findOneAndUpdate` with `$inc`.
- SQL views/functions/`generated` columns → compute in code. PostGIS (geofences, distance) → `@vms/domain` geo helpers, or MongoDB `2dsphere` + `$geoWithin`/`$near` where the old code used ST_* functions.

## Policies (port of the RLS policies, by table)

`tenant`: branches, customers, customer_sites, suppliers, gps_accounts, invoices, invoice_lines, payments, payment_allocations, finance_categories, notification_channels, notification_deliveries.
`tenantVendor` (vendorId): vehicles, drivers, vehicle_driver_assignments, device_assignments, membership_vendors, alerts, trips, trip_stops, trip_segments, trip_events, telemetry_points, vehicle_states, geofence_events, fuel_events, fuel_transactions, bills, finance_entries, maintenance_plans, work_orders, vehicle_components.
`tenantVendorOrTenant`: devices, documents, files.
`tenantVendorOrShared`: geofences, alert_rules, notification_targets.
`vendorSelf`: vendors.
`tenantUser`: sync_mutations.
`custom`: memberships, tenants, roles, work_order_lines (visible when its work order is). Copy the USING clause from `packages/db/migrations/*_security.sql`.
`global` (sys() only): users, sessions, refresh_tokens, mfa_totp, mfa_recovery_codes, otp_challenges, password_tokens, permissions, role_permissions, platform tables.
Check the `*_security.sql` migration of your tables. If a table is missing above, read its policy there.

## Sync specs (port of the sync triggers)

vendors `{entity:"vendor", vendorMode:"self", wide:false}` · branches `{"branch","none",true}` · customers `{"customer","none",true}` ·
suppliers `{"supplier","none",true}` · vehicles `{"vehicle","vendorId",false}` · drivers `{"driver","vendorId",false}` ·
devices `{"device","vendorId",false}` · documents `{"document","vendorId",false}` + dependent owner (vehicle/driver) ·
vehicle_driver_assignments: dependents vehicle + driver (onlyDependents) · device_assignments: dependent vehicle (onlyDependents) ·
customer_sites: dependent customer (wide, onlyDependents) · trips `{"trip","vendorId",false}` ·
trip_stops / trip_segments / trip_events: dependent trip (onlyDependents) · fuel_transactions `{"fuel","vendorId",false}`.

## Routes

```ts
route({ method: "PATCH", path: "/vehicles/:id", access: { permissions: ["vehicle.update"] }, uuidParams: ["id"],
        body: vehicleUpdate, handler: ({ auth, params, body }) => vehiclesService.update(auth!, params.id!, body) });
```
- Status: Nest defaults to 201 for POST and 200 otherwise. Copy every `@HttpCode`.
- `@Query()` DTOs: pass the same zod schema from `@vms/contracts` as `query`. `@Body()`: as `body`.
- File downloads, CSV, SSE/streams, redirects: return a `Response`.
- The web client (`apps/web/src/lib/api/*.ts`, `lib/offline/*`) is the consumer. When unsure about a response shape, check the contract in `packages/contracts` and how the UI reads it.

## Infra replacements

- Redis caches → in-memory `Map` with TTL (per process).
- Redis pub/sub live bus → in-process `EventEmitter`.
- BullMQ queues → `onDomainEvent` / `registerJob`.
- S3 → MongoDB GridFS (bucket `files`) through `server/infra/storage.ts`. Signed URLs become short-lived HMAC-signed `/api/v1/files/...` URLs.
- `mail.service` / `sms.service` → `server/infra/mail.ts` / `server/infra/sms.ts` (nodemailer; the log SMS provider prints OTPs to the server console).

## Rules for agents

1. Edit only your own module folders, plus files you are told you own. Never edit `apps/web/src/app`, `components`, `lib` (except agent H), `server/core/*` or another agent's module. If you need a core change, describe it in your final report.
2. Do not run `npm install`, `next build`, `next dev` or long-running processes. Ask for new dependencies in your report. Installed: mongodb, jose, argon2, otplib, nodemailer, zod, @vms/*.
3. Type-check with `npx tsc --noEmit -p apps/web/tsconfig.json 2>&1 | grep "src/server/modules/<your-module>"` from the repo root. It takes a minute and a lot of memory, so run it at most 3–4 times. Errors in other agents' folders are not yours.
4. Keep the old comments that explain business rules. Write new comments only where the MongoDB translation is not obvious.
5. Final report: what you ported (file → file); anything not ported or changed in behaviour (and why); cross-module calls you made against not-yet-ported services; core changes you need.
