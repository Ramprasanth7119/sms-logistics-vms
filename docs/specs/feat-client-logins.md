# Client logins and the Department login

Status: built, awaiting lead review
Branch: feat/client-logins
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## 1. Outcome
An MRF, Apollo, Apollo DC or Milk login lands on "My trips" and sees only its own customers' trips, their status and Unbilled / Billed / Paid (with due date), never an amount; a Department login creates and manages those client logins and nothing else.

## 2. Goals and non-goals
- Goal: new `customer` scope, `client_viewer` and `department_admin` system roles, `customerIds` on the membership, row filtering in `col()`, one read-only client route family, client portal page, dev fixtures.
- Non-goal: no live database step, no merge of feat/trip-finance-status, no client write of any kind, no per-client branding.

## 3. Actors and permissions
| Role | Can do |
|---|---|
| client_viewer (scope customer) | `client_trip.read`: GET /client/trips and /client/trips/export. Nothing else; every other route is 403. |
| department_admin (scope tenant) | `user.read`, `user.manage`, `role.read`, `customer.read`. In code it may grant, see, edit, disable and invite `client_viewer` memberships only. |
| tenant_admin | Unchanged, plus it can assign the two new roles. |
| all other roles | Unchanged. None holds `client_trip.read`. |

## 4. Design
- `SCOPE_TYPES` gains `customer`. `memberships.customerIds` holds the login's customers. At sign-in the access service expands them with every descendant (`customers.parentCustomerId`, 3 levels) into `AuthContext.customerIds`.
- `col()` policy: for a customer-scope caller every collection is empty unless it names a customer relation. Only `trips` does (`customerField: "customerId"`); `memberships` returns the caller's own row. No customerIds means no rows. Writes through `col()` are refused for customer scope (insert check and an explicit deny on update/delete).
- Router: for a customer-scope caller, any route that is only "authenticated" (search, overview, sync, notifications, branches) is 403 unless it is under /auth/. All other routes need a permission the client does not hold.
- Access-cache key includes customerIds.
- Users module: `canAssignRole` for the department actor is true for `client_viewer` only; list/get/update/invite are filtered to client_viewer memberships; customers must exist in the tenant.
- Client portal: `/my-trips` page with `ClientShell` (brand bar and the one page, no menu, search, alerts or offline sync). Filters: status, payment, date range, trip no; Excel export.
- Payment status: `trips.invoiceId` plus the invoice's status. Unbilled = none, draft or cancelled; Billed = issued or partially_paid (shows the invoice due date); Paid = paid. Amounts are never selected. TODO(feat/trip-finance-status): that branch adds `trips.billing`; when both land, read the status from `trips.billing` and keep the invoice lookup only as the fallback (marked in `client-trips.service.ts`).
- Dev fixtures: `seed/client-fixtures.ts` (MRF, Apollo, Apollo DC under Apollo, Milk) and `seed.ts client-customers` (refuses production).

## 5. Decisions (recommended defaults taken)
- Role keys `client_viewer`, `department_admin`; one new permission `client_trip.read`.
- Apollo sees Apollo DC trips (parent includes children).
- The client route reads vehicle number, customer name and invoice status with `sys()` by id, only for ids that came out of the client's own scoped trips, projecting names and status only.
- A client login is read-only and has no access to files, documents or other pages.

## 6. Checks
1. permissions package: roles.test.ts (client role scope and permission, no other role holds it).
2. unit: grant-policy.test.ts (department assigns client_viewer only).
3. integration `client-logins.test.ts`: MRF cannot read Apollo trips by list, detail, track, export, search, board, reports, notifications, alerts, files; 403 on every write, finance and money route; no-customer clients see nothing; department_admin cannot escalate or touch non-client users; other roles unchanged.
4. integration `phase1-access.test.ts` still passes.
5. Not run: browser check (no database), full suites and build (CI).

## Questions for the lead
1. Role names and keys (`client_viewer`, `department_admin`) and the single permission `client_trip.read`: built as recommended.
2. Should Apollo see Apollo DC trips? Built yes (children roll up). Reverse by listing Apollo DC separately and dropping the parent link.
3. Department login also holds `customer.read` so it can pick customers; this lets it open the Customers page (names, GSTIN). Alternative: a names-only customer picker route. Built as is.
4. Department and clients: MFA is not required for them (`MFA_REQUIRED_ROLES` unchanged). Should the Department login require it?
5. Client login with an email and no password is "invited"; the Department uses the existing invite and Copy set-password link flow (needs `user.manage`, which it has for client rows).
6. A client without a trip invoice shows Unbilled even for trips not completed; confirm that is the wording they want.

## Owner steps (live database)
1. Deploy; the catalog sync creates the two roles and the permission by itself on first request.
2. Create or confirm the customers MRF, Apollo, Apollo DC, Milk in Customers; set Apollo DC's parent to Apollo (edit customer, parent field via API: `parentCustomerId`; there is no screen field yet).
3. As tenant admin create the Department user (role Department), then create the four client logins (role Client, choose the customer) and send the set-password links.
4. The customers index `tenantId + parentCustomerId` is created automatically (partial, new field only); no data migration.

## Checkpoints
Checkpoint: PASS 9e04d7d 2026-12-18 self-review (subagent) 1 must-fix fixed (scoped writes not denied for customer scope)
