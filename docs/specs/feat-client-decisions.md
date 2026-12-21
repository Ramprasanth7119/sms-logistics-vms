# Delayed, planned arrival, and who sees 3PL trips

Branch `feat/client-decisions`, cut from `fix/report-times-and-eta` with `fix/delayed-tile-reminder-link` merged in. Decided by Ram on 2026-12-19, who holds the client's requirements (3PL is for SMS's own staff). Points 1 and 2 are to be confirmed with the client.

## Rules
1. **Delayed** means one thing: the trip is on the road (`running`) and its planned arrival has passed. The Delayed tile, its list, the "Running late" chip, the trip page and the dashboard use it. A late trip that is also near its destination counts as late.
2. **No GPS, no guess.** Without a GPS position the list, the board and the trip page show the planned arrival. The assumed speed is no longer shown as an arrival time or "Average speed", and no longer decides "Running late". With GPS the trips list and the trip page keep the measured arrival, and the trip page says "May arrive late" when it is after the plan. The daily board has no GPS position, so it always shows the planned arrival.
3. **3PL trips are hidden from client logins**, also when the trip carries MRF or Apollo as its customer (list and Excel).
4. **The Operations Head has full access to 3PL trips.** This was already so; tests now prove it.
5. **A Trip Desk login takes MRF, Apollo and Apollo DC only.** The server now refuses a 3PL customer, as the screen did. A login that already has one keeps it until it is removed. **Replaced the same day by `feat-3pl-trip-desk.md`:** a Trip Desk may now be given a 3PL client.

## Not changed
- The "trip late" alert still also covers a truck that has not left on time.
- The town shown for a truck without GPS ("Near Dharmapuri") and its progress are still estimated and marked "Estimated automatically".
- The auto-call lines: code untouched. They follow "Running late", so they now appear once the planned arrival has passed.

## Permissions (for review)
Points 3 and 5 remove access; nothing gains access. No migration.

## Checks
- [x] Unit: the delayed rule, no estimate without GPS
- [x] Integration: 3PL hidden from a client's list and Excel; Operations Head creates and completes a 3PL trip; Trip Desk with a 3PL customer refused on create and edit; tile equals list
- [x] Browser at 1440 and 390

## Checkpoints
Checkpoint: PASS 8c94086 2026-12-19 backend, frontend 0 must-fix fixed
- Fixed from the review: "May arrive late", a test for a login that already has a 3PL customer, and the board wording above. Also the "Planned" label on wide screens.
- Kept: a trip on hold is not Delayed. A device that has been offline shows the old estimates until its next sync.
