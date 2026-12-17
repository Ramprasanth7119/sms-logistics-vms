@AGENTS.md

# SMS Logistics · Vehicle Management System (VMS)

Read this first. It is the current state of the project; `docs/history/HANDOFF-MONGODB-MIGRATION.md` is the old build log (partly out of date).

## What this is
A fleet / trip-operations platform for **SMS Logistics** (a V-One Automation client). First customer workflow is **MRF**, a vendor (fleet) under the SMS Logistics tenant. The product replaces their **Excel + AppSheet** routine: daily truck board, trips, driver advances, fuel and toll, rate card, finance, reports, live GPS tracking.
- Brand in the UI is **SMS Logistics · Fleet Management**. Never "V One".
- Lineage: the real product was the platform branch `feature/vms-platform` of `psperiyasamy91-pixel/vone_vms` (NestJS + Postgres). It was ported to **one Next.js app on MongoDB** with the UI and features kept. `apps/api` and `packages/db` are retired (kept, not built; excluded from lint/test/typecheck). Do not extend them.

## Stack and layout
- npm workspaces + Turborepo. Node per `.nvmrc`.
- `apps/web`: Next 16 (App Router) + React 19 + Tailwind, Dexie offline engine, MapLibre, Recharts, pdf-lib, exceljs.
  - `src/app/(app)` admin/office UI, `(account)` driver's own `/account` portal, `(auth)` sign-in (`/login`, `/finance-login`), `app/api/v1/[...path]` the whole API.
  - `src/server/core`: the framework that replaced NestJS/Postgres RLS: `mongo.ts` (`tx()`, scoped `col()` = row-level security, auto sync change-log), `router.ts` (guards, validation, throttling, idempotency), `audit.ts` (hash-chained), `events.ts`, `scheduler.ts`.
  - `src/server/modules/*`: one folder per domain (advances, alerts, audit, auth, board, dashboard, exports, files, finance, fleet, fuel, imports, maintenance, master-data, rates, reports, search, sync, tenants, tracking, trips, users, ...). Rules for porting/adding: `src/server/PORTING.md`.
  - `scripts/`: `seed.ts` (Excel import), `api-smoke.ts`, `gps-simulator.ts`, `tracking-demo-*.ts`, `env-init.mjs`.
- `packages/{contracts,domain,permissions}`: shared zod contracts, domain logic, RBAC. **Changing these needs a dev-server restart.**
- Docs: `docs/architecture.md`, `docs/mrf-data-audit.md` (Excel audit, client Q&A, import module status).

## Run it
```
npm ci
cd apps/web && npm run env:init      # creates .env.local with generated keys; then add MONGODB_URI/MONGODB_DB
npm run dev                          # from repo root; http://localhost:3000/login
```
- Needs MongoDB **with transactions** (Atlas or a local replica set). Production DB is Atlas cluster `Cluster0`, database `sms_vms`, region ap-south-1. Use the **non-SRV** URI if SRV DNS fails on your network.
- First data load: `IMPORT_ADMIN_PASSWORD=... npm run db:import` (from `apps/web`; `--reset` rebuilds the DB). There is **no Demo Data mode** (removed on request).
- Checks: `npm run typecheck`, `npm run lint`, `npm test` (vitest), `apps/web/scripts/api-smoke.ts` (end-to-end API checks on a throwaway `<db>_smoke` copy; the full run takes 15+ min on Atlas, run it in the background), Playwright `e2e/mrf.spec.ts` (read-only; needs `E2E_EMAIL`, `E2E_PASSWORD`, `E2E_CHROME`). `next build` needs `NODE_OPTIONS=--max-old-space-size=6144`.

## Deployment
- **Vercel**, one Next.js project, **Root Directory `apps/web`** (config in `apps/web/vercel.json`, region `bom1`, daily cron `/api/v1/internal/cron/all` with `CRON_SECRET`, API `maxDuration` 60 s). Env vars come from the git-ignored `apps/web/.env.vercel` (ask the owner; never commit secrets, never paste them in docs/chat).
- Repo of record: **`Ramprasanth7119/sms-logistics-vms`**, branch `main` (what Vercel deploys). The Vercel project is on Ramprasanth's Hobby account, which builds only commits authored by him: a merge made by anyone else does not deploy until he redeploys, or the project moves to a Pro team. `origin` in older clones points to someone else's repo (`psperiyasamy91-pixel/vone_vms`): never push there.
- Limits driven by Vercel: Excel import 3 MB, documents 4 MB, no background process (jobs run via cron; `RUN_JOBS_IN_PROCESS=false`).

Background documents (specs, client call analysis, client sheets, reports): `docs/reference/README.md`.

## State at handover (2026-12-11)
Last commit `de5a48b` (2026-10-12). Feature-complete for the MRF scope below; nothing half-built in git.
Done: MRF data model and Excel import wizard (batches, matching, conflicts, undo) · daily board · trips and Trip History PDF · advances with settlement, recovery and driver `/account` portal · lane rate card · fuel and toll (duplicate guards) · fleet intelligence dashboard · finance role portal (`finance_manager`, own menu) · reports and Excel exports in the client's own sheet layouts · live tracking and geofencing with a Demo simulation (`tracking/demo.ts`) · offline engine and sync · audit log.
**Waiting, not built:** module 6 (cloud connector to MRF's Excel storage: no access given) and module 7 (historical workbooks: files not sent). SMS sign-in for drivers is off until an SMS provider exists (`SMS_PROVIDER=none`); no SMTP, so new users are activated with "Copy set-password link". Admin password change was pending the owner's choice.

## How every task runs
The flow is light on purpose: only four things are refused (below); everything else is a reminder.
1. **Branch.** Never change code on `main`: `git switch -c feat/<name>` (or `fix/<name>`).
2. **Spec.** Run the `feature-intake` skill. It writes `docs/specs/<branch with / replaced by ->.md`. Screen-only changes and bug fixes use its short form (outcome, at most 5 checks); API, database, permission, money, import, cron and sync work uses the full form.
3. **Build** test-first with the `tdd` skill; `frontend-engineering`, `backend-engineering` and `database-engineering` are the standards for their folders, `.claude/rules/` the short binding form.
4. **Checkpoint** with the `checkpoint` skill before saying the work is done, and again before a push only if commits came after it. It runs the fast checks (typecheck, lint, the unit tests and integration files for what changed), then only the reviewers whose folders changed: `frontend-standards-reviewer`, `backend-standards-reviewer`, `database-reviewer`, `api-complexity-reviewer`. They report **must fix** and **judgement** findings; must-fix items are fixed before the push. The production build and the full test suites run in CI on the pull request, not locally.
5. **Commit** with explicit paths (never `git add -A` / `git add .`), conventional messages.
6. **Push** the branch and open a pull request. Ramprasanth (developer) builds on branches and opens the pull requests.
7. **Lead review.** The lead, Karthick (senior developer), pulls the branch and re-tests it with the `lead-review` skill, then merges into `main`. Nobody else merges or pushes `main`.

**The guard** (`.claude/hooks/guard.mjs`, tests: `npm run test:hooks`) refuses: a push to `main`, any force push, reading or printing `.env` files (`.env.example` is fine), and the moves listed in `.claude/dojo/forbidden.json`. It reminds, without blocking, when a commit or push has no spec or a push is past the last checkpoint. The lead (Karthick) enables pushing `main` for their own session only, in their git-ignored `.claude/settings.local.json`: `{ "env": { "VMS_LEAD": "1" } }`. Force pushes stay refused for the lead too.

Owner decisions (never guessed by Claude): sign-in, roles and permissions, money rules, the audit log, deleting data, any step on the live `sms_vms` database, Vercel settings, a new dependency, CI. On a feature branch, Claude writes such a question under `## Questions for the lead` in the spec and builds the rest; Karthick answers it at the lead review.

## Working rules learned from the client and owner
- **Keep the UI.** Never redesign on your own initiative; simplify a page only when asked. Sidebar stays short: new non-daily pages go under "More".
- Deliver **one module at a time** and stop for "continue" when the owner/client asked for that.
- Real data only on dashboards: show nothing (null) rather than invented figures.
- Excel is the client's source until cut-over **2026-10-09** (VMS is the source of truth for trips from then).
- Money: stored as exact decimals; one-at-a-time rules (active trip, open assignment, current document) are enforced by flag fields plus in-transaction checks.
- After adding routes or permissions the dev server must be restarted.
- Browser walkthroughs: use a throwaway DB and a spare port, never the live `sms_vms`.
- Keep per-process caches in mind: live bus and access cache are in-memory, so several instances need a shared bus.

## Open items / ideas (none started)
1. Modules 6 and 7 above when MRF provides access/files.
2. SMS provider + SMTP for driver OTP and invite mails.
3. Security hardening listed in `docs/history` core follow-ups (security headers/CORS, per-user throttles, atomic `findOneAndUpdate` variant).
4. Remove `apps/api` and `packages/db` once the team agrees (they only serve as reference for the old Nest logic).
