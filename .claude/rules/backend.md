---
paths:
  - "apps/web/src/server/**"
  - "apps/web/src/app/api/**"
---

# Backend rules (apps/web/src/server)

The API is `/api/v1`, served by Next.js route handlers that dispatch to `route()` declarations in each module. `src/server/PORTING.md` is the long form of these rules; read the part you need. `apps/api` and `packages/db` are retired: never edit or extend them.

## Structure
- A module is `src/server/modules/<name>/` with `collections.ts`, `routes.ts`, `<x>.service.ts` (class plus a lowerCamel singleton), `jobs.ts` if any, and `index.ts` importing them. Copy the shape of a neighbouring module.
- Other modules are used only through their exported services, never by querying their collections.

## Routes
- Every route declares `access`: `"public"`, `"authenticated"`, `"platform"` or `{ permissions: [...] }` with the narrowest permission from `@vms/permissions`.
- Bodies and query strings are validated with a zod schema from `@vms/contracts` (`body:` / `query:`); ids with `uuidParams`.
- State-changing routes accept an `Idempotency-Key` (the router handles it); a client retry must never write twice.
- Errors are `Errors.*` / `AppError`: no stack traces, queries or echoed input in a response.

## Data and transactions
- `col(name)` is scoped to the caller's tenant and vendor (the old row-level security): never add tenant filters by hand for visibility, but do set `tenantId` / `vendorId` on inserts. `sys(name)` bypasses the scope and is used only where the old code did.
- Every write path runs inside `tx()`. A read the write depends on (version, status, a one-at-a-time rule) is made inside the same `tx()`. Plain reads, lists and reports stay outside it.
- Nothing outside the database happens inside `tx()` (it may run twice): mail, HTTP and live events go through `afterCommit()` / `eventsService.emit()`.
- Changes to money, trips, advances, users and settings write an audit event (`auditService.record`) in the same transaction.
- Sequence numbers come from `nextTenantCounter()` inside the insert's `tx()`.

## Money, time, limits
- Money is a decimal string end to end: `@vms/domain` decimal helpers in code, `$toDecimal` in pipelines. Never `Number()` or `parseFloat` for money that is stored or summed.
- Dates are `YYYY-MM-DD` strings in IST via `@vms/domain` dates helpers; ranges are half-open.
- Vercel limits: a request has 60 s, there is no background process (jobs run from the daily cron, `RUN_JOBS_IN_PROCESS=false`), uploads are capped (Excel 3 MB, documents 4 MB). Caches and the live bus are per process.

## Detail
`.claude/skills/backend-engineering/` holds the longer standard and the review checklist. It never relaxes this file.
