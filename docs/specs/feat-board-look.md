# Daily board: easier to read at a glance

Branch `feat/board-look`, on top of `main` (0152c10). Asked by Ram on 2026-12-23: "This looks simple, make it attractive". The board is shown on the big LED screen.

## What changed (board page and a few style rules only)
1. **Fleet at a glance**, above the search box: "18 of 44 on a trip" in large numbers, the share of the fleet working, and one bar split by status. Clicking a part of the bar, or a legend entry, filters the board to that status; clicking again shows all.
2. **Status colour edge** on every row and phone card, in the same colours as the group headings, so the groups stand out from across the room.
3. **Vehicle number as a plate** (bordered, bold) and the **driver's initials** in a round badge.
4. **Fewer solid blue buttons:** "Assign" on free trucks is now an outlined button. Solid blue stays for trip steps (Start, Moving, Arrived).
5. In the Load column, "No load" now reads "Ready for a load".

No data, API, permission or behaviour change. No new colours (the status colours already used by the group headings) and no blur.

## Browser check
Local dev server and local database, admin login, Chrome, dark and light themes at 1440 and 390 px. The summary showed "18 of 44 on a trip · 41%". Clicking "In transit" showed 5 trucks, and clicking it again showed all 44. No sideways scroll, 0 page errors.

## Karthick to decide
Only the look: whether "Assign" should stay solid blue.
