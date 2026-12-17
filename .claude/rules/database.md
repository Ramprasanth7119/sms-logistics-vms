---
paths:
  - "apps/web/src/server/**/collections.ts"
  - "apps/web/src/server/core/mongo.ts"
  - "apps/web/src/server/core/collections.ts"
  - "apps/web/scripts/migrate.ts"
  - "apps/web/scripts/seed.ts"
---

# Database rules (MongoDB)

- Collections are declared with `defineCollection` (name = the old SQL table, fields = camelCase). Field types follow `src/server/PORTING.md` "Documents": decimal strings for money, `YYYY-MM-DD` for dates, `Date` for timestamps, and nullable fields stored as explicit `null`, never missing.
- Every rule the database can hold is an index: unique indexes named after the old constraint (`vehicles_tenant_reg_uq`) because code branches on `constraintName(err)`; a partial unique index on an explicit flag for "only one open" rules.
- A new unique index on an existing collection fails if live data already breaks it. Ship a dry-run check in `scripts/migrate.ts` first and say so in the spec; the owner runs it against live.
- Data changes to existing documents go through `scripts/migrate.ts`: dry run by default, `--apply` writes, safe to run twice. Never run it, or any write, against the live `sms_vms` database: use a local or throwaway database.
- A query on a collection that grows (trips, telemetry_points, finance_entries, fuel_transactions, audit_logs) must be served by an index; check `collections.ts` before adding one.
- Transactions have a time limit: long report reads stay outside `tx()`.

## Detail
`.claude/skills/database-engineering/` holds the longer standard and the review checklist. It never relaxes this file.
