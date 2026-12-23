# Login features (tick boxes per login)

Status: built for the 2026-12-23 demo. **Permissions change: needs Karthick's review before merge.**
Branch: feat/login-features

## What Ram decided (2026-12-23)
SMS Logistics wants one login per person, and Admin ticks which features each login gets.

## How ticks work
- Ticks only take away from the login's role. They never add. A Trip Desk login cannot be given amounts by ticking Finance.
- No ticks saved (`features: null`) means the whole role. Every login that exists today stays as it is.
- Only the features the role has are stored. A tick for something the role does not have is dropped.
- A permission that is in no feature group is always kept (own advances, the client login's own trips).

## The 12 features
| Key | Tick box | Covers |
|---|---|---|
| trips | Trips and daily board | see, add, edit trips, assign trucks, client names |
| trip_steps | Trip steps | start, arrive, complete, cancel |
| files | LR copy and documents | upload and open LR copies and documents |
| import | Excel import | bring rows in from Excel |
| reports | Reports and Excel export | open reports, download Excel |
| tracking | Live tracking | map, geofences, alerts |
| vehicles | Vehicles | trucks, maintenance, GPS devices |
| drivers | Drivers | driver list and details |
| fuel | Fuel and toll | diesel, toll, bunks |
| advances | Driver advances | request, pay, settle |
| finance | Finance and amounts | freight, billing, payments, expenses, rates |
| admin | Users and settings | logins, audit log, vendors, clients, settings |

The list lives in `packages/permissions/src/features.ts`.

In the Add and Edit dialogs the boxes are grouped (Daily work, Fleet, Money, Admin), only those the role has, with an "x of y features on" line, Select all and Clear; a whole tile toggles its box.

## Guard rails
- An Admin (tenant_admin) login always has every feature: ticks are refused (400, "Admin logins always have every feature"). Making a login Admin clears its old ticks.
- A login must keep at least one feature: an empty list, or only features the role does not have, is refused (400, "Tick at least one feature").
- Unknown feature names are refused (422).
- A role with no features at all (Client) cannot be given ticks.
- The existing rules stay: nobody changes their own access, nobody changes a login with more access than theirs, and the version check still applies.
- When the role changes and no new ticks are sent, the old ticks are applied to the new role. If none of them fit, the change is refused.

## Where it is enforced
- The membership stores `features`. When access is loaded (`auth/access.service.ts`), the role's permissions are narrowed by it.
- So every check that reads permissions follows the ticks: route checks, the checks inside services, search, dashboard, sync and `/auth/me`.
- A change applies on the next request (the membership version goes up and the access cache is checked against it).
- The Trip Desk route list is unchanged and still applies on top.
- The audit entry `membership.created` / `membership.updated` records the features.

Not affected by ticks: who receives alert notifications (chosen by role), and the two-factor rule (by role).

## Karthick to decide
1. Accept the permissions change itself (this spec).
2. A person who creates or edits logins can give features they do not have themselves in one case: the Operations Head, whose ticks were reduced, can still create a full Trip Desk login. Keep, or limit to the granter's own features?
3. A granter whose ticks were reduced cannot manage logins of a role that needs the removed permissions, even if that login is ticked narrower. Keep this strict rule?
4. Should alert notifications also follow the ticks?
5. Some ticks depend on others (for example Trip steps without Trips and daily board). Nothing forces them together today.
6. The Trip Desk role has no Excel import on this branch, so ticks cannot give it (ticks never add). If the desk should import, that is a role change.

## Tests
- `packages/permissions/src/features.test.ts`: null keeps all; ticks keep only ticked and ungrouped permissions; never adds; every grouped permission exists and is in one group only.
- `apps/web/test/integration/login-features.test.ts`: narrowing and clearing, Excel import refused without the tick, Trip Desk narrowed from the start, Admin and empty-list refusals, ticks cleared on becoming Admin, audit entry.

## Browser check (lead session, local DB, combined preview with the open PRs)
- Admin > Users & access > Edit the Finance login: 9 feature boxes shown. Unticked "Driver advances" and "Fuel and toll", saved; the list shows the "Custom features" tag. Done at 1440 px; restoring all ticks done at 390 px. No sideways scroll, 0 page errors.
- Finance login menu before: Advances & settlements and Fuel & toll present; after unticking: both gone; after restoring: back.
- Server, same Finance session without signing out: `GET /advances` 200 → 403 after unticking → 200 after restoring (the access cache follows the change at once).
- Not checked in a browser: an Operations login (no known local password), a Trip Desk login with reduced ticks.
