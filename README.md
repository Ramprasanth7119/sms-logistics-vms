# VMS — Fleet Management System

Multi-tenant, offline-first fleet management: vendors, vehicles, drivers, trips, GPS, fuel,
finance/GST, alerts. Built phase by phase; see [docs/architecture.md](docs/architecture.md).

**Current status:** Phases 1–9.
- **Phase 1:** sign-in, organizations, roles and permissions, tenant/vendor isolation, audit trail, user management, theming and CI.
- **Phase 2:** vendors, customers, suppliers, branches, vehicles (Vehicle 360), drivers, assignments, GPS/fuel devices, documents and compliance.
- **Phase 3:** offline work (data on the device, queued changes synced exactly once, Sync Center, offline app shell).
- **Phase 4:** trips:
  - Trip board, full lifecycle, vehicle swap with history, printable trip sheet.
  - GPS provider webhooks (generic JSON, Traccar) with validation.
  - Live tracking map with live updates, geofences with entry/exit/dwell events, automatic trip start and arrival from GPS, GPS health.
- **Phase 5:** fuel:
  - Fuel records with bills, approval and plausibility checks.
  - Tank-sensor refill and theft detection matched to bills.
  - Mileage, cost per km, vehicle ranking, driver comparison and trends.
- **Phase 6:** finance and GST:
  - Income and expenses with approval, posting and reversal; automatic postings from trips, fuel and bills; period close.
  - GST invoices from completed trips (CGST/SGST or IGST, financial-year numbering, printable), supplier bills and payments with allocation.
  - P&L per vendor and vehicle (shared costs allocated by distance), receivables/payables ageing, GST summary and cash flow.
- **Phase 7:** alerts and notifications:
  - 14 built-in alert types plus custom rules, configurable per organization, vendor and vehicle.
  - Deduplication, cooldown, auto-resolve, escalation and quiet hours.
  - In-app bell, email, Telegram and WhatsApp with delivery tracking and retries.
- **Phase 8:** maintenance and compliance:
  - Service plans by date and distance, work orders with parts and labour (cost posted to the P&L), tyres and batteries.
  - Maintenance-due alerts; document reminders at 30/15/7/1 days and on expiry; expiry heatmap.
- **Phase 9:** reports and analytics:
  - 19 standard reports with filters, totals and drill-down; print / PDF and Excel / CSV export.
  - Analytics dashboard: profit trend and waterfall, vendor / vehicle / route profitability, cost per km, fuel efficiency, utilization, on-time performance, driver ranking, anomalies, maintenance cost.

The demo seed creates the specification's fleet: MRF 40, Milk 30, Apollo 25 and Saint Tobin 15 vehicles.

## Running locally

Requirements: Node 22.12+, Docker Desktop.

```bash
npm install
npm run keys:generate          # creates .env with fresh development keys
npm run infra:up               # PostgreSQL+PostGIS :5433, Redis :6380, S3 :8333, Mailpit :8026
npx turbo run build --filter=./packages/*
npm run db:migrate             # schema, row-level security, roles, permission catalog
npm run db:seed                # demo tenant (MRF, Milk, Apollo, Saint Tobin)

npm run dev --workspace @vms/api      # API  http://localhost:4000/api/v1  (docs: /api/v1/docs)
npm run dev --workspace @vms/web      # Web  http://localhost:3000
npm run dev:worker --workspace @vms/api   # worker: GPS processing, outbox relay, housekeeping
npm run gps:simulate --workspace @vms/api  # optional: demo vehicles move (SIMULATOR_SPEEDUP=10 for speed)
```

Emails (invitations, password resets) appear in Mailpit at http://localhost:8026.
Driver OTP codes are printed in the API log (development SMS provider).

### Demo accounts

All email accounts use the password in `SEED_PASSWORD` (default `Vms@Demo2026!`).

| Email / phone | Role | Access |
|---|---|---|
| `admin@demo.smslogistics.in` | Tenant Admin | whole organization |
| `ops@demo.smslogistics.in` | Operations Manager | whole organization |
| `fleet@demo.smslogistics.in` | Fleet Manager | whole organization |
| `finance@demo.smslogistics.in` | Finance Manager | whole organization |
| `viewer@demo.smslogistics.in` | Viewer | read-only |
| `mrf.admin@demo.smslogistics.in` | Vendor Admin | MRF only |
| `mrf.ops@demo.smslogistics.in` | Vendor Operator | MRF only |
| `milk.admin@demo.smslogistics.in` | Vendor Admin | Milk only |
| `+919800000001` | Driver (OTP sign-in) | own records, MRF |
| `platform@demo.smslogistics.in` | Platform Admin | tenant onboarding only |

`MFA_ENFORCEMENT=false` in the development `.env` so demo admins can sign in without an
authenticator app. It must be `true` in staging and production (the API refuses to start otherwise).

## Tests

```bash
npx turbo run lint typecheck test   # unit + integration (API tests start containers via Testcontainers)
npm run test:e2e                     # Playwright; needs the API and web app running (see above)
```

The offline E2E tests need the production build (`npm run build --workspace @vms/web`, served from
`apps/web/out`), because the service worker is registered only in production builds.

The API suite includes tenant and vendor isolation tests, a permission matrix for every role,
a check that every route declares its authorization, and database-level row-level-security tests.

## Containers

```bash
docker build -f apps/api/Dockerfile -t vms-api .     # API, worker and migration job (one image)
docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.example.com/api/v1 -t vms-web .
```

Run migrations as a one-off job before each deploy: `node packages/db/dist/cli/migrate.js`
(with `DATABASE_OWNER_URL`). The worker runs `node apps/api/dist/worker.js`.
