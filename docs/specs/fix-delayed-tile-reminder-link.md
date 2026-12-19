# Delayed tile shows all late trips, payment reminder opens the trip

Status: in review
Branch: fix/delayed-tile-reminder-link (on top of feat/driver-call-whatsapp)
Approved-by: Ramprasanth, 2026-12-19 (asked in chat to test everything built and complete the pending items; bug fix, short form)

## Outcome
Clicking Delayed on Trips lists as many trips as the tile says. Finance clicks a payment reminder in the bell and the trip opens.

## Cause
1. The tile counts late trips of every tab. The click filtered only the open tab, so 37 became 3.
2. The reminder had no link of its own, so the bell opened the Alerts page, which Finance cannot see.

## What changes
1. With Delayed on, the list covers every tab and the chip says "Delayed, all tabs". The pace chips are hidden, because they count trips under way only. Any other tile with a click switches Delayed off.
2. A new payment reminder carries `/trips/view?id=...`. Reminders sent before this still open the Alerts page.

## Questions for the lead
- "Delayed" has three meanings: the Trips tile includes missed departures, the dashboard counts only trips on the road past their arrival time, and a trip's own delay also counts late arrivals. Which one should every screen use?

## Checkpoints
- 2026-12-19: the reminder test failed without the fix and passed with it (GitHub checks on 74cb391 and 920287d). Browser at 1440 and 390 px on a local copy: tile 38, list 38; Finance's reminder opened the trip. Own review only, no independent one. There is no automated test for the tile.
