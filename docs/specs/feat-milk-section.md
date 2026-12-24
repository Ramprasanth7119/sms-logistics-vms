# Milk as a client, like MRF and Apollo

Branch `feat/milk-section`, on top of `main` (0152c10).

## What Ram decided (2026-12-22, corrected 2026-12-23)
- Milk is a client of SMS Logistics, handled the same way as MRF and Apollo.
- One person handles Milk. They get a Trip Desk login with only Milk ticked. It works exactly like the MRF desk: Trips, Trip sheet, LR copy and Excel import, for Milk trips only, with no amounts.
- Admin and Finance see Milk in the normal pages (Dashboard, Trips, Vehicles, Finance), like every other client.
- The separate Fleet Intelligence pages (AI tracking, cold chain, fuel, 8 AM report, tankers) are **not** part of this app. An earlier version of this branch added them. The commit "remove the separate Milk pages" takes them out again, so they are not in the final diff.

## What changes
`apps/web/src/lib/clients.ts` lists Milk after Apollo DC. That has three effects:
1. Every client dropdown (Users & access, trip form, sheet, list filters) offers Milk with the main clients, not under "3PL (external)".
2. A new Milk trip is stored with `thirdParty: false`, like MRF and Apollo.
3. A Milk desk sees Milk trips that are not 3PL, the same rule as the MRF desk.

No change to sign-in, roles, permissions, the audit log, the API routes or packages. A Milk desk login is made with the existing Users & access screen: role Trip Desk, client Milk.

## Tests
- `lib/clients.test.ts`: Milk is offered after Apollo DC and is no longer in the 3PL list.
- `test/integration/trip-desk-logins.test.ts`: the 3PL examples now use another 3PL customer, and a new test pins Milk as a main client (a Milk trip is saved as not 3PL and the Milk desk sees it).

## Karthick to decide or do
1. Before merging, on live: count trips with the Milk customer and `thirdParty: true`. Any such trip would stop showing to the Milk desk (staff still see it under 3PL). If there are some, set them to `thirdParty: false`, or leave them under 3PL.
2. On live, check that a Milk customer exists (the dev fixtures have one). Then create the Milk desk login in Users & access.

## Browser check
Local dev server and local database only, Chrome at 1440 and 390 px:
- **Admin:** no Milk menu group, `/milk` returns "page not found", and the Trips client filter reads MRF, Apollo, Apollo DC, Milk, 3PL (external). No sideways scroll. One page error on the first desktop load, not seen again at 390 px; it was not traced.
- **MRF desk:** Trips and Sheet only, MRF trips only, no Milk anywhere. No sideways scroll, 0 page errors.
- **Not checked in a browser:** a Milk desk login. New logins get an invite, not a password, so none could be signed in locally. It uses the same code as the MRF desk, and `trip-desk-logins` (53 tests) covers a Milk desk seeing Milk trips.

Checks: tsc 0 errors, eslint 0 errors (3 old warnings), unit 142 of 142, integration `trip-desk-logins` 53 of 53.
