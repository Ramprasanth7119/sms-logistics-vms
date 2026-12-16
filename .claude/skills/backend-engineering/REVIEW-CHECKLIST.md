# Backend review checklist

Each item is must-fix when broken, unless marked (judgement).

1. Every new or changed `route()` declares `access` with the narrowest permission; nothing is `public` or `authenticated` that should need a permission.
2. Body and query are validated with a `@vms/contracts` zod schema; path ids with `uuidParams`.
3. Data access uses `col()`; any `sys()` is justified by a matching use in the old code or a platform-only route.
4. Inserts set `tenantId` (and `vendorId` where the collection has one).
5. Every write runs inside `tx()`, and a read the write depends on is made inside the same `tx()`.
6. Nothing outside the database (mail, HTTP, live events) runs inside `tx()`; it goes through `afterCommit()` / `eventsService.emit()`.
7. Money, trips, advances, users and settings changes write an audit event in the same transaction.
8. Money stays a decimal string (`@vms/domain` helpers, `$toDecimal` in pipelines); no `Number()`/`parseFloat` on stored or summed amounts.
9. Dates are IST `YYYY-MM-DD` from `@vms/domain`; ranges are half-open.
10. Errors are `Errors.*`/`AppError`; no stack traces, queries, ids of other tenants or echoed input in responses or logs.
11. No personal data (phones, licence numbers, bank details) in logs or error messages.
12. Work fits in 60 s per request; anything longer or periodic is a cron job that is safe to run twice.
13. Other modules are called through their exported services, not their collections.
14. Contracts changes are matched by the screens that use them in the same branch.
15. A new permission or a widened role is flagged for the owner, not silently added.
16. Integration tests cover 401, 403 (low-privilege role), 400, tenant B → 404 and success, reading stored documents (and the audit row) back.
17. No `.skip`, `.only`, `eslint-disable` or `@ts-ignore` added; no assertion loosened.
18. (judgement) A service method does more than one job, or repeats logic that `@vms/domain` already has.
