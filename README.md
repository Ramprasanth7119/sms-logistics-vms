# SMS Logistics · Fleet Management (VMS)

A fleet and trip-operations platform for **SMS Logistics**. It replaces the Excel and AppSheet routine of their first vendor, **MRF**: the daily truck board, trips, driver advances, fuel and toll, the lane rate card, finance, reports, and live GPS tracking.

It is **one Next.js app on MongoDB**: the pages and the whole API (`/api/v1`) are served by `apps/web`. `CLAUDE.md` holds the project's current state and working rules; read it before changing anything.

## Layout

- `apps/web`: Next 16 (App Router), React 19, Tailwind, a Dexie offline engine, MapLibre, Recharts, pdf-lib, exceljs.
  - `src/app/(app)`: the office pages; `(account)`: the driver's own `/account` portal; `(auth)`: sign-in.
  - `src/app/api/v1/[...path]`: the API entry point.
  - `src/server/core`: the server framework (tenant-scoped collections, transactions, router and guards, the hash-chained audit log, events, scheduled jobs). `src/server/PORTING.md` holds the rules for adding to it.
  - `src/server/modules/*`: one folder per area (advances, alerts, audit, auth, board, finance, fleet, fuel, imports, maintenance, rates, reports, tracking, trips, users and others).
- `packages/contracts`, `packages/domain`, `packages/permissions`: shared request and response schemas, domain rules, and roles and permissions. The app uses their builds: after changing one, rebuild it and restart the dev server.
- `apps/api` and `packages/db`: the retired NestJS and PostgreSQL version, kept only as a reference. They are not built, tested or deployed.

## Running locally

Requires Node (version in `.nvmrc`) and MongoDB 6.0 or later **with transactions**, so a replica set: Atlas, or a local single-node replica set.

```bash
npm ci
cd apps/web && npm run env:init   # writes .env.local with freshly generated keys
# then set MONGODB_URI and MONGODB_DB in apps/web/.env.local
cd ../.. && npm run dev           # http://localhost:3000/login
```

There is no demo data and there are no demo accounts. The first data load imports the client's Excel sheets and creates the admin account with a password you choose:

```bash
cd apps/web
IMPORT_ADMIN_PASSWORD='<choose one>' npm run db:import    # --reset rebuilds the database
```

Use a throwaway database and a spare port for walkthroughs and experiments, never the production database.

## Checks

```bash
npm run typecheck && npm run lint && npm test   # from the repository root
```

- `npm test` runs the shared packages' tests and the web app's unit and integration tests. The integration tests start an in-memory MongoDB replica set (`mongodb-memory-server`, which uses a `mongod` on `PATH` when there is one).
- `apps/web/scripts/api-smoke.ts` checks the operations API end to end on a throwaway copy of the data (`<MONGODB_DB>_smoke`); the usage line is at the top of the file.
- `apps/web/e2e/*.spec.ts` are Playwright tests against a running app (`npm run test:e2e`).
- A production build needs `NODE_OPTIONS=--max-old-space-size=6144 npm run build`.

## Data migrations

One-off migrations live in `apps/web/scripts/migrate.ts` and only report what they would do unless given `--apply`:

```bash
cd apps/web
npm run db:migrate -- trip-invoices [--apply]   # records on each trip the invoice it is on
npm run db:migrate -- references                # lists duplicates that block the new unique indexes (read-only)
```

## Deployment

- **Vercel**, one project with Root Directory `apps/web`; configuration in `apps/web/vercel.json` (region `bom1`, a daily cron calling `/api/v1/internal/cron/all`).
- Vercel has no long-running process, so set `RUN_JOBS_IN_PROCESS=false` there; the cron runs the jobs, authorized by `CRON_SECRET`.
- Every environment variable is described in `apps/web/.env.example`. The production values are held by the owner: never commit them or paste them into documents or chat.
- `AUDIT_HMAC_KEY` keys the audit-log chain. Set it once and never change it.

## Documentation

- `CLAUDE.md`: current state, working rules, and open items.
- `docs/audit/`: the December 2026 code review, the fix plan, and the progress log with the evidence for each fix.
- `docs/mrf-data-audit.md`: the client's Excel sheets, questions and answers, and the import module.
- `docs/reference/README.md`: specifications, client call notes and client sheets.
- `docs/architecture.md` and `docs/history/`: the original NestJS and PostgreSQL design and build log, kept for history.
