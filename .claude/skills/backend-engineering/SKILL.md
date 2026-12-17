---
name: backend-engineering
description: How the API is built in apps/web/src/server (route(), scoped col(), tx(), audit, events, cron jobs) and in packages/contracts, domain and permissions. Use when writing or changing server code or shared packages, and as the standard the backend-standards-reviewer checks against.
---

# Backend engineering

`.claude/rules/backend.md` is the short, binding form and `apps/web/src/server/PORTING.md` the long form; this file is the working summary. [REVIEW-CHECKLIST.md](REVIEW-CHECKLIST.md) is what the reviewer checks.

## Adding a route
1. Schema in `packages/contracts/src/<area>.ts` (zod), exported from its index.
2. Service method in `src/server/modules/<name>/<x>.service.ts`: writes inside `tx(async (s) => { ... })`, reads outside unless a write depends on them.
3. Route in `modules/<name>/routes.ts`: `route({ method, path, access: { permissions: ["<narrowest>"] }, body, query, uuidParams, handler })`.
4. If the module is new, import it from the modules index so the router sees it, and restart the dev server.
5. Integration test in `apps/web/test/integration/<name>.test.ts` with `world.ts` clients: 401, 403 with a low-privilege role, 400, tenant B → 404, success with stored documents read back.

## Rules that are easy to miss
- `col(name)` adds the tenant and vendor scope; `sys(name)` does not. Inserts still set `tenantId` (and `vendorId`).
- Side effects (mail, live events, HTTP) go through `afterCommit()` / `eventsService.emit()`; the transaction may run twice.
- Audit with `auditService.record(...)` inside the same `tx()` for money, trips, advances, users and settings.
- Numbers shown to people (trip codes and the like) come from `nextTenantCounter()` inside the insert's `tx()`.
- Unique-index violations become friendly errors through `constraintName(err)`; keep index names stable.
- Throw `Errors.*`; never return stack traces, queries or the input value.
- Money: decimal strings with `@vms/domain` helpers. Dates: `YYYY-MM-DD` IST via `@vms/domain` dates.
- Vercel: 60 s per request, no background process; long work belongs in the daily cron job (`/api/v1/internal/cron/all`) and must be safe to run twice.

## Checking
`npx vitest run --project integration test/integration/<file>.test.ts` from `apps/web` for the module you changed, plus `npm run typecheck`. The whole suite runs in CI.
