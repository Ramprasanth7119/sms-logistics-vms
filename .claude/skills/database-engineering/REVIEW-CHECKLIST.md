# Database review checklist

Each item is must-fix when broken, unless marked (judgement or owner).

1. New collections use `defineCollection` with the old table name, camelCase fields and a `policy` matching the PORTING.md "Policies" table or their nearest neighbour.
2. Money fields are decimal strings, dates `YYYY-MM-DD`, timestamps `Date`; nullable fields are written as explicit `null`.
3. Unique indexes are named `<table>_<fields>_uq` (or the old constraint name) and the code that handles their violation uses `constraintName(err)`.
4. "Only one open" rules have a partial unique index on an explicit flag plus an in-transaction check.
5. Every query on a growing collection (trips, trip_stops, telemetry_points, finance_entries, fuel_transactions, driver_advances, audit_logs, sync_change_log) has an index that starts with `tenantId` and matches its filter and sort.
6. Writes happen inside `tx()`; long report reads do not.
7. Pipelines `$match` before `$lookup`/`$group`, sum money with `$toDecimal`, and cap their date range.
8. A `scripts/migrate.ts` step dry-runs by default, is safe to run twice, and logs counts, not personal data.
9. Nothing connects to or writes the live `sms_vms` database; no connection string is committed.
10. A new unique index on an existing collection ships a dry-run check for existing duplicates. (owner: running it on live)
11. Deleting or rewriting existing data, or changing a scope policy. (owner)
12. A new partial index uses a filter the planner can prove from the queries it serves (`$gt: ""`, not `$type: "string"`, for "has a value").
13. (judgement) An index that duplicates the prefix of another one.
