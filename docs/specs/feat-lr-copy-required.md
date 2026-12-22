# LR copy required before a trip is completed

Branch `feat/lr-required`, on top of main (0152c10). Short form: one server rule and the screens that show it. Requirement BR-05. Decided by Ram on 2026-12-22: the LR copy is mandatory.

No change to sign-in, roles, money rules, stored data or packages.

## What changes
1. **Server:** completing a trip (`POST /trips/:id/complete`, also the Daily board's "Unloaded" step, which uses the same call) is refused with 409 "Upload the LR copy before completing this trip." when the trip has no uploaded LR copy. Nothing else changes in that case (status, version and income stay as they were).
2. **Trip page:** "Complete" is greyed out while there is no copy, with the line "Add the LR copy first, then complete the trip" and a link to the LR copy panel. Uploading a copy enables it at once.
3. **Daily board and Vehicle 360:** when the next step is Complete and there is no copy, the row button reads "Add LR copy" and opens the trip page at the upload. The step dialog also says it and cannot be confirmed.
4. The board response now carries `hasLrCopy` for the truck's current trip.

## Limits
- Excel imports of old bookings (import wizard, `seed/excel-import.ts`) are not blocked: they write completed trips directly, and old sheet trips have no copies. Trips already completed are not touched.
- Only "complete" needs the copy. Abort, cancel, hold and the other steps do not.
- Trip changes made offline are checked when they reach the server; a completion without a copy comes back as the same message.
- GPS never completes a trip (it only starts and arrives them), so it needs no exception.

## Questions for the lead
Decided by Ram 2026-12-22 (answer to "Must every trip have an LR copy before it can be completed?": yes, mandatory). None open.

## Checks
- [x] Type check and lint (0 errors), unit tests (142), plus 3 new domain tests for the rule
- [x] Integration `trip-lr-indent`: completion refused (409, trip unchanged) without a copy, allowed after upload; `trip-desk-logins` and other tests that complete trips now upload a copy first
- [x] Re-run on this branch: `phase2-signin` and `phase6-imports` integration files, 21 tests pass (they had failed only under machine load)
- Not checked: a real phone, offline completion in a browser

## Browser check
Local preview (Chrome, 1440 and 390 px, admin login, demo data). Only a trip that is "arrived" shows Complete; a "running" trip's next step is "Mark arrived", so it never showed the hint (not a bug).
- Trip TRP-2026-000079 marked arrived, no copy: "Complete" greyed out, line "Add the LR copy first, then complete the trip" with the "Go to LR copy" link.
- Uploaded a small image: the hint went away and "Complete" became enabled without a reload.
- `/board`: the row for an arrived trip without a copy shows "Add LR copy".
- API: `POST /trips/:id/complete` on arrived trip TRP-2026-000087 without a copy returned 409 "Upload the LR copy before completing this trip."; trip stayed "arrived".
- No sideways scroll at 390 px on the trip page or the board; 0 page errors.
- Not browser-checked: Vehicle 360 tab (same logic and message as the board), a real phone.

## Checkpoints
- None yet
