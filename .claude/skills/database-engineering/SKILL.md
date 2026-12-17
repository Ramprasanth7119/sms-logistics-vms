---
name: database-engineering
description: How MongoDB collections, indexes, data changes and aggregation pipelines are built in this repo (defineCollection, scoped col(), tx(), scripts/migrate.ts). Use when adding or changing a collection, an index, a migration step, seed or import writes, or a heavy query, and as the standard the database-reviewer checks against.
---

# Database engineering

`.claude/rules/database.md` is the short, binding form; the "Documents" and "Policies" parts of `apps/web/src/server/PORTING.md` are the long form. [REVIEW-CHECKLIST.md](REVIEW-CHECKLIST.md) is what the reviewer checks.

## Collections
- Declared with `defineCollection("<old_sql_table>", { policy, timestamps, indexes: [...] })` in the module's `collections.ts`; fields camelCase.
- Types: `_id` UUID string; money as decimal strings; dates `YYYY-MM-DD`; timestamps `Date`; nullable fields stored as explicit `null`.
- Scope: the spec's `policy` decides how `col()` filters it: `tenant`, `tenantVendor`, `tenantVendorOrTenant`, `tenantVendorOrShared`, `vendorSelf`, `tenantUser`, `custom` or `global` (`sys()` only). The table of which collection uses which is in PORTING.md "Policies"; a new collection copies its nearest neighbour's.

## Indexes
- Name every unique index after the old constraint (`<table>_<fields>_uq`) because errors map through `constraintName(err)`.
- "Only one open" rules: a partial unique index on an explicit boolean flag, plus an in-transaction check.
- Order: equality fields first (`tenantId`, then the filter), then the sort field, then ranges.
- A partial index is used only when MongoDB can prove the query falls inside its filter. It cannot prove `{ x: { $type: "string" } }` from `x: "<value>"`, so such an index is never used for that lookup (measured 2026-12-17). For "only documents that have x", filter on `{ x: { $gt: "" } }` and check with `explain()` on a local database.
- A new unique index on an existing collection can fail on live data: add a dry-run check to `scripts/migrate.ts` and list it for the owner.

## Changing existing documents
- Through `apps/web/scripts/migrate.ts`: dry run by default, `--apply` to write, safe to run twice, logs counts only.
- Run it only against a local or throwaway database. The owner runs it against live `sms_vms`.

## Heavy reads
- Reports and dashboards: `$match` on indexed fields first, then `$group`; sum money with `$toDecimal`; cap date ranges; keep long reads outside `tx()`.
