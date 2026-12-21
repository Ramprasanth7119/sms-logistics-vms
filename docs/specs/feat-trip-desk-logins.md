# Operations Head and Trip Desk logins

Status: approved, edge-case review included
Branch: feat/trip-desk-logins (after #2 to #10 and fix/ui-layout-pass are merged)
Approved-by: Karthick, 2026-12-19, relayed by Ramprasanth: go with the recommendation (all seven decisions in section 9).

## 1. Outcome
An SMS staff member whose login is ticked for MRF signs in, adds an MRF trip, assigns a free truck, uploads the LR copy and marks the trip completed, and never sees an Apollo trip or an amount; the Operations Head does the same for every client and creates those logins.

## 2. Goals and non-goals
- Why: the client asked for "Department" logins (MRF, Apollo, Apollo DC) to run the daily work in an AppSheet-like screen. SMS's own staff use them (Ramprasanth, 2026-12-19). `feat/client-logins` built a read-only page for people outside SMS, which does not do this job.
- Goal: the Department role becomes the Operations Head: all trips, all clients, 3PL, and it creates the Trip Desk logins.
- Goal: a new Trip Desk role that works only on the trips of its ticked clients.
- Goal: one login per person. A person who handles two clients has both ticked.
- Goal: a truck or driver already on any trip is refused for everyone, also when the other trip is hidden from the caller.
- Non-goal: logins for people who work at MRF or Apollo.
- Non-goal: billing by the desk (finance only), reports, live map, offline use, Milk (a separate application).

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| trip_desk (new, scope `desk`, one or more customers) | read, add, edit, assign, start and complete trips of its customers; upload and read their LR copies; download them as Excel; see payment status | other customers' trips 404; every route not listed in section 5 403 |
| department_admin, shown as "Operations Head" | everything operations_manager can do, plus create, edit and disable trip_desk logins | 403 on finance writes and on any other role |
| tenant_admin | everything, including creating Finance, Operations Head and Trip Desk logins | unchanged |
| finance_manager | sets Unbilled, Billed or Paid | unchanged |
| all other roles | unchanged | unchanged |

## 4. Happy path
1. Admin creates the Operations Head login and the Finance login.
2. The Operations Head creates "Kumar", role Trip Desk, and ticks MRF.
3. Kumar signs in and lands on Trips, which shows only MRF trips: late ones, ones waiting for a truck, and completed ones with no LR copy come first.
4. Kumar adds a trip in the sheet (client already MRF), picks Actual or Additional, and picks a truck. Trucks on another trip are shown as "Busy" and cannot be picked.
5. Kumar uploads the LR copy and marks the trip completed.
6. Finance marks it Billed; Kumar sees "Billed, due 25 Dec 2026".

## 5. Contract
- `packages/permissions`: `SCOPE_TYPES` gains `desk`. New role `trip_desk` ("Trip Desk"), scope `desk` only, permissions `trip.read`, `trip.create`, `trip.update`, `trip.assign`, `trip.start`, `trip.complete`, `file.upload`, `file.read`. `department_admin` keeps its key, is renamed "Operations Head", and gets the `operations_manager` list plus `user.manage` and `role.read`.
- `memberships.customerIds` (exists) holds the ticked customers; a ticked parent includes its children, so Apollo includes Apollo DC (`access.service.ts`). At least one is required for scope `desk`.
- Row filter (`core/mongo.ts`): for scope `desk`, `trips` is filtered by `customerId` on read, and an insert or update whose `customerId` is outside the list is refused. A collection not named below returns nothing. Read by tenant: `trip_stops`, `trip_segments`, `trip_events`, `vehicles`, `drivers`, `vehicle_driver_assignments`, `vehicle_states`, `branches`; `customers` returns the ticked ones only; `files` only where the owner is a visible trip.
- Router: scope `desk` may call only the routes below and `/auth/*`; any other route is 403, whatever its permission.
  - `GET /trips`, `GET /trips/places`, `GET /trips/stats`, `GET /trips/:id`, `POST /trips`, `PATCH /trips/:id`, `POST /trips/:id/assign`, `POST /trips/:id/` with `schedule`, `unassign`, `dispatch`, `start`, `arrive` or `complete` (not `cancel`, `abort`, `hold`, `resume` or `swap-vehicle`), `POST /trips/:id/stops/:stopId`
  - `POST /files/uploads`, `POST /files/:id/complete`, `GET /files`, `GET /files/:id/download-url`, for trips only
- New `GET /desk/vehicles`, `access: { permissions: ["trip.assign"] }`: id, registration number, type, truck owner id, default driver id and name, `busy` true or false. It never returns the other trip.
- New `GET /desk/trips/export`, `access: { permissions: ["trip.read"] }`, query as `GET /trips`: Excel with trip no, date, client, type, LR no, vehicle, driver, from, to, status, reached, payment status, due date. At most 5000 rows.
- Amounts: for scope `desk` the server returns `incomeAmount`, `rateType` and `rateAmount` as null and `billing` as status, unbilled reason and due date only. A request body from the desk containing a rate is refused with 400.
- Busy check (`trips.service.ts`: `assignTx`, `assertVehicleFree`, `assertDriverFree`): reads all trips of the tenant, not only the caller's rows. A desk caller gets "TN36BS0013 is busy on another trip" without the trip code; other callers keep today's message.
- `canAssignRole`: department_admin may grant `trip_desk` only.
- Collections: no new collection, index or migration. The role catalog sync adds the new role on deploy.
- Audit: the existing `trip.*`, file and membership events, which record the person's own user id.
- Screens: the Trips list, sheet, create dialog and trip page are reused. The desk menu has Trips and Sheet. The client dropdown lists only the ticked clients and is fixed when there is one. The 3PL choice is hidden from the desk. The Users page form for Trip Desk shows the client ticks.

## 6. Acceptance criteria
All in `apps/web/test/integration/trip-desk.test.ts` unless named.
1. Given no session, when `GET /desk/vehicles`, then 401. *("rejects signed-out")*
2. Given a desk login for MRF, when it lists trips, then only MRF trips return; when it opens, edits or assigns an Apollo trip by id, then 404 and the stored trip is unchanged. *("sees and changes only its clients")*
3. Given a desk login for MRF, when it creates a trip with the Apollo customer, with no customer, or as 3PL, then 400 and no trip is stored; with MRF, then 201 and the trip and its audit row are read back with this user's id. *("creates only for its clients")*
4. Given TN01AB1234 is assigned to an Apollo trip, when the MRF desk assigns it, then 409 "TN01AB1234 is busy on another trip", without the trip code, and the MRF trip stays scheduled; the same for a driver. *("refuses a truck busy on a hidden trip")*
5. Given a desk login, when it reads any allowed route or the Excel file, then no freight, rate, advance, invoice number or other amount is present. *("shows no amounts")*
6. Given a desk login, when it calls each finance, report, board, search, sync, users, vehicles, drivers and settings route, then 403. *("is refused everything else")*
7. Given a desk login for Apollo, then it sees Apollo and Apollo DC trips; given one for Apollo DC, then only Apollo DC. *("a parent includes its children")*
8. Given a desk login with no customers, or one whose ticks were removed, then it lists no trips and can create none. *("no clients, no trips")*
9. Given the Operations Head, when it creates a Trip Desk login for MRF, then 201; when it grants or edits any other role, including its own, then 403. *(`grant-policy.test.ts` and "the Operations Head creates only desk logins")*
10. Given a body with a rate from the desk, then 400 and the value is not echoed; given a tenant B trip id, then 404; given an MRF desk with no MRF trips, then an empty list. *("validates input and tenant")*

Browser check on the local database at 390 and 1440 px, light and dark: the happy path as Kumar, then Finance.

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|
| 1 | Who uses the logins | SMS's own staff | developer 2026-12-19 | 2 |
| 2 | Two desks assign the same truck at once | The vehicle lock in `assignTx` lets one win; the other gets 409 | `trips.service.ts` | 4 |
| 3 | Truck assigned, not yet on the road | The unique index covers only trips under way, so the widened check is what stops it | `trips/collections.ts` | 4 |
| 4 | Two people edit one trip | The version check refuses the second save | `assertVersion` | existing |
| 5 | Desk enters an LR number used by a hidden trip | Refused: "already used on another trip", which names no trip | `trips_tenant_lr_uq` | 3 |
| 6 | Trip with no customer, or a 3PL trip | Not visible to a desk; the Operations Head and Admin handle it | developer 2026-12-19 (main clients and 3PL) | 3 |
| 7 | Ticks changed while signed in | Takes effect on the next request, because each request reads the membership version | `access.service.ts` | 8 |
| 8 | Staff member leaves | The login is disabled, not deleted, so the history stays | users module | existing |
| 9 | More than 5000 trips in an export | The first 5000 by date, as in the client export | `client-trips.service.ts` | 5 |

Groups swept with nothing new: Time and dates (existing trip rules); Offline (n/a: the desk is online only, sync is 403); GPS and Excel import (n/a: not reachable by the desk); Rollout (no stored data changes); Personal data (the driver's phone stays visible because the desk calls drivers).

The `edge-case-analyst` review was run on 2026-12-19 from its own instructions. Its findings are in section 7a, which wins wherever it differs from section 5.

Pre-mortem: the likeliest failure is a leak through a route nobody thought of, such as trip stops or files read by id without checking the trip. The route list in section 5 and test 6, which walks every registered route, are there for that. The second is a truck booked twice because one check still reads only the caller's rows; test 4 covers truck and driver.

## 7a. Changes from the edge-case review
1. Row filter: the `desk` branch runs before every policy kind, for reads and for writes, and refuses any collection that is not named. Write collections are named too: `trips`, `trip_stops`, `trip_events`, `trip_segments`, `files`, the truck's status, and the audit log.
2. Trip stops, events and segments are read only through a trip the desk can see. `GET /trips/places` is built from visible trips only, so MRF never sees Apollo's drop points.
3. Files: a desk may list, open or upload only a file owned by a trip it can see; the service checks the trip on every call by file id. Vehicle and driver papers are 404. No change to stored files is needed.
4. Amounts: `incomeToday` in `GET /trips/stats` is null for the desk. Billing returns status, reason label, due date and days left; finance's free-text note, invoice number, credit days and bill date are left out. Desk answers are built from a list of allowed fields, not by blanking fields.
5. Busy check: it covers assign, dispatch, start and swap, and all messages that carry a trip code. The driver check today covers only trips under way; it now also covers `assigned`, as the truck check does, for every role.
6. A 3PL trip is hidden from the desk even when its customer is MRF. The desk cannot set or change `thirdParty` or the truck owner, nor move a trip to a customer outside its ticks. The truck owner comes from the chosen truck; with no truck yet, from the tenant's own fleet.
7. The desk also needs names of truck owners, its customers' sites, and the alert count of its own trips; those are read for visible trips only.
8. The route list is checked by method and path in the guard and refuses by default, including routes open to any signed-in user (search, overview, sync, notifications, alerts). Test 6 walks every registered route.
9. Users: the rules written for `client_viewer` and scope `customer` move to `trip_desk` and `desk`. The Operations Head sees and edits only Trip Desk logins, cannot touch an admin or finance login, and cannot add an email or phone that already belongs to another user. That refusal does not say who it belongs to. Only Admin creates Client logins.
10. The Operations Head does not get `rate.manage`, because changing rates is a money write and section 3 refuses those. It can still see freight and reports, as an Operations Manager can.
11. Validation errors are 422 in this API; read 400 as 422 in sections 5 and 6.
12. `department_admin` is not in `main` yet, so no live login changes. Create desk logins only after the deploy has finished.

## 8. Alternatives considered
1. Give today's Client login write access: rejected. If SMS later gives MRF's own people a login, they could edit trips.
2. One shared login per client ("MRF"): rejected. The history could not say who changed a trip, and a person handling two clients would sign in and out all day.
3. Use the Operations Manager role and only filter the screens: rejected. Hiding in the screen does not stop the API.

## 9. Owner decisions
Roles and permissions are Karthick's to decide. All seven were answered on 2026-12-19.

| # | Question | Blocks? | Answer |
|---|---|---|---|
| 1 | Are the two roles and the permissions in section 3 right? Recommended: yes. | yes | As recommended (Karthick via Ramprasanth, 2026-12-19) |
| 2 | Names "Operations Head" and "Trip Desk"? Recommended: yes. | yes | As recommended (Karthick via Ramprasanth, 2026-12-19) |
| 3 | May the desk request a driver's trip advance? Recommended: no in this version, because it shows an amount; the Operations Head requests it. | yes | As recommended (Karthick via Ramprasanth, 2026-12-19) |
| 4 | May the desk cancel, hold or abort a trip, or swap the truck after it has left? Recommended: no, the Operations Head does it, because both can hide a mistake. | no | As recommended (Karthick via Ramprasanth, 2026-12-19) |
| 5 | May the desk see why a trip is Unbilled, such as "POD not received"? Recommended: yes, because the desk is who can send the missing paper. | no | As recommended (Karthick via Ramprasanth, 2026-12-19) |
| 6 | Keep the read-only Client login for MRF's own people later? Recommended: keep the code, create no such logins now, and let only Admin grant it. | no | As recommended (Karthick via Ramprasanth, 2026-12-19) |
| 7 | May a driver's phone number show to every desk? Recommended: yes, they call drivers daily. | no | As recommended (Karthick via Ramprasanth, 2026-12-19) |

## Changes after approval
- 2026-12-19, after the lead review (PR #15) reached `main`: section 7a item 12 no longer holds. `department_admin` is in `main`, so on deploy an existing Department login becomes an Operations Head: it gains every client's trips and can no longer manage Client logins. See question 11.
- The lead review's rule for an email or phone that already has an account is kept and now covers Trip Desk logins. A person who already has a desk login here gets "already has access"; anyone else gets one refusal that names nobody.
- A rate sent as null by a desk is refused as well. The code review found that null on an edit wiped the stored rate.
- Section 4 step 3: the ordering was not built. The list keeps its tabs and the Delayed and Waiting for load tiles filter it, because a mixed order would break the paging. See question 10.

## Questions for the lead
See section 9.

## Checkpoints
Checkpoint: PASS c5e33ca 2026-12-19 independent review of the branch, then a frontend review of the last commit, 1 must-fix fixed
- Must fix, fixed: a desk could wipe a trip's rate by sending it empty. Any rate field from a desk is now refused, with a test.
- Browser check as the MRF desk at 1440 and 390 px: add in the sheet, assign, start, arrive, complete. The four screen problems it found are fixed in c5e33ca.
- Judgement, kept: the menu test checks permissions with "every" where the menu uses "some"; each item has one permission, so the result is the same.
- Judgement, kept: the Analytics link checks `finance.read` only. The page also needs `report.read`, and every system role with the first has the second.
- Judgement, kept: a desk's client is filled in on the new sheet row once the client list has loaded.

## Questions for the lead

Decisions taken where the spec was silent (the more restrictive option each time). Please confirm or change:

1. Own fleet owner of a desk trip is the vendor with code "SMS". A desk trip with no truck, when no "SMS" vendor exists, is refused (422).
2. On desk assignment the trip's owner follows the chosen truck (its stops follow too).
3. Operations Head granting a login whose email or phone already belongs to a user gets one 409 that names nobody, as in the lead review; editing someone else's login outside Trip Desk answers 404; editing own membership answers 403.
4. Client logins can now be granted by the Tenant Admin only (the older "department grants client logins" tests were changed to match 7a).
5. The driver-busy check now also counts `assigned` trips, for every role.
6. `GET /desk/vehicles` lists active trucks not in maintenance, any owner in the company, with a `busy` flag.
7. A desk may send `thirdParty:false`; `true` is refused. Automatic freight posting and distance reads run as system for a desk completion.
8. `/auth/me` carries `membership.customers` (id, name) for desk logins only; the client dropdowns read it, since a desk may not call `/customers`.
9. Desk driver cell on the sheet and the assign dialog use the truck's usual driver; a desk cannot pick another driver (`/drivers` is not allowed for it).
10. The desk list is not ordered "late, waiting for truck, completed without LR copy" first (section 4 step 3). Are the tabs and tiles enough?
11. Before deploying: does any live Department login exist? It would become an Operations Head with access to every client's trips. Disable it first if that is not wanted.
