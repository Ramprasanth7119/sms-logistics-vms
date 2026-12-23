# Trip Desk logins can import bookings from Excel

Branch `feat/trip-desk-import`, on top of main (0152c10). Short form: a permission, and server and screen limits around the existing import wizard. Decided by Ram on 2026-12-22 ("give them access; it may be removed later").

No change to sign-in, money rules, stored data shape or packages.

## What changes
1. The Trip Desk role gets `data.import`. A desk login now sees **Excel import** in its menu (and `/imports` opens for it).
2. **Bookings only.** The data type list shows Bookings (Today Booking) only. Any other data type, and the old one-step upload `POST /imports`, answer 403.
3. **Own clients only.** In the review and in the final import, a row whose consignor is not one of the desk's ticked clients is marked invalid "Not one of your clients." and never saved. A consignor VMS does not know is invalid "Client not found: ask the office." An empty consignor is invalid too (the desk could not see such a trip). The Consignor column must be mapped.
4. **No amounts.** Freight, vendor freight, trip advance, toll, diesel, loading, unloading and commission are never offered in Map columns, dropped from the mapping on the server, blanked in the sample rows, and removed from messages and the validation report. A desk import creates no advance and no charge, and never changes or clears an amount on a trip that exists.
5. **No new records.** The desk's import never creates drivers, trucks, clients or vendors and never applies changes to older trips. The "Create them when importing" and "Apply the changes" options are hidden; the review says "Ask the office to add new drivers or trucks first."
6. **History.** The Status & history tab lists only the imports that login ran. Opening one works; undo is not available to a desk (the office undoes).
7. **3PL.** A booking for one of the desk's 3PL clients gets the 3PL mark, as when the desk adds a trip by hand.
8. Imports by a desk are audited as `data.imported` with the desk login as actor, like any import.

## Removing it later
Delete `"data.import"` from `DESK_PERMISSIONS` in `packages/permissions/src/roles.ts`. The menu entry, the page and every route follow the permission. (The desk-only filters in `imports/desk-import.ts` then simply never run.)

## Limits and judgement calls
- A new trip for a booking whose freight is blank still takes the agreed lane rate from the rate card, as for the office; the desk does not see it.
- A booking that lands on a placed indent (same truck and day) leaves that trip's amounts and postings as they are when a desk imports it.
- The desk does not save its column mapping (it would overwrite the office's saved one).
- A desk can see that a file was imported before and by whom (name of the colleague), as the office does.
- Rows are matched to clients by name (trimmed, any case), the same lookup the importer uses.

- A row is refused ("Ask the office") when its LR, shipment or load already belongs to another client's trip, or when its truck or driver is on another client's open trip that day or before (lead review, 2026-12-23). Before this, such a row completed the other client's running trip and posted its freight, or took over its placed indent.

## Deploy
Nothing to run. The role catalog syncs when the app starts (it compares a signature of the roles and permissions), so existing Trip Desk memberships get `data.import` on the first start after deploy. Users sign in again or refresh their session to see the menu entry.

## Questions for the lead
None. Permission decided by Ram 2026-12-22; removable by deleting `data.import` from `DESK_PERMISSIONS`.

## Checks
- [x] Type check, lint, unit tests (see report)
- [x] Integration `desk-import`: own-client row saved; another client and unknown client refused; no amounts stored; other datasets 403; own history only, no undo; admin import unchanged
- [x] Browser check done (below)

## Browser check
Local preview, desk login MRF Trip Desk (ticked client: MRF), admin login, Chrome headless, at 1440 and 390 px. Test file = a copy of the 3-row sample with an own-client row, another client's row and an unknown client's row.
- Desk menu shows "Excel import"; the import page offers Bookings only; the Map columns list has no money fields (freight, advance, toll, diesel, loading, unloading, commission, vendor freight).
- Preview: own client row = New; other client = "Not one of your clients."; unknown client = "Client not found: ask the office."; no "Create them" option; no amounts shown.
- Import saved 1 trip for MRF (completed, visible under Trips > History); stored trip has no freight field. History shows only the desk's own import, no undo button.
- 1440 and 390 px: no sideways scroll, 0 page errors on every step.
- Admin: all 6 data types offered, money fields present in Map columns, page unchanged.
- Fixed in this check: the confirm popup told the desk an import "can be undone", and the Done step offered links to pages the desk cannot open (Expenses, Advances, Reports). Now no undo text for the desk and only the Trips link.
- Not re-checked in the browser after that fix: the preview's role catalog was re-synced by another restart without `data.import`, so the desk login lost access; it needs a preview restart (catalog sync at start). The fix is covered by type check and lint only.

