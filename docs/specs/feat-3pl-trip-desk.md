# A Trip Desk login for a 3PL client

Branch `feat/3pl-trip-desk`, on top of `feat/client-decisions` (PR #21). Asked by Ram on 2026-12-19, who holds the client's requirements: "What if 3pl comes into the picture, add a manual adding option". It replaces point 5 of `feat-client-decisions.md`. Ram asked for it at once, so the spec was written with the code and not shown before it.

## What changes
1. **Add user, role Trip Desk**: the list shows MRF, Apollo and Apollo DC first, then the other customers under "3PL (external)".
2. **Add a 3PL client**: a name that is not in the list can be typed. It is added as a client when the login is saved. Cancel, or a refused login, adds nothing. A name that already exists (whatever its case, spaces or dashes) is used, not added twice.
3. **What that desk sees**: the trips of its 3PL client, also those marked 3PL. Never another client's. A desk with MRF or Apollo still does not see their trips marked 3PL.
4. **Trips it adds** for a 3PL client are stored as 3PL, so the Operations Head and the admin find them under 3PL.

A 3PL client is any customer that is not MRF, Apollo or Apollo DC (`lib/clients.ts`) nor a sub-customer of one.

## Permissions (for review)
- The Operations Head has no `customer.manage`. It can now add a client, but only by name and only together with a Trip Desk login. `POST /customers` still answers 403. The add is in the audit log under its name.
- A Trip Desk can now see 3PL trips, of its own 3PL clients only (`deskTripFilter`, `deskAllows`).
- Read-only client logins are unchanged: 3PL trips stay hidden from them.
- No migration, no new package. Desk logins that already hold a 3PL customer start to see its 3PL trips.

## Questions for the lead
None. Ram decides the 3PL rule with the client.

## Checks
- [ ] Integration: 3PL client on create and edit, typed client added once, nothing left after a refusal, a 3PL desk's reach, a mixed desk
- [ ] Browser at 1440 and 390
