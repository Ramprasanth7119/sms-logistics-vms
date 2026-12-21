# Report times in IST, one arrival time, and paise in advances

Branch `fix/report-times-and-eta`, cut from `fix/assign-busy-hint`. Short form: bug fixes found in testing, no new screen.

## Problems
1. Report downloads (Excel and CSV) wrote times in UTC. A fill at midnight on 19 December showed as 18 December 18:30. The other Excel lists were already right.
2. A running trip could show three arrival times. The trip page used an assumed speed even when the truck's GPS gave a measured one.
3. An advance of 1200.555 was accepted, shown as 1,201 on the confirm step and stored as 1200.56. An old error also stayed on the confirm step.

## Changes
1. Report times are Indian time in Excel and in CSV (`2026-12-19 00:00`).
2. With a GPS position, the trip page uses the same arrival, speed and distance left as the trips list. Without one, the list and the details panel show the trip page's estimate instead of the plan or a dash.
3. Advances and settlements take at most two decimals. The old error is cleared before the confirm step, which shows the paise.

## Checks
- [x] Unit tests for each of the three
- [x] Downloaded report opened and compared with the database
- [x] One arrival time in the list, the trip header and the details panel, with and without GPS

## Checkpoints
Checkpoint: PASS e30b9a8 2026-12-19 frontend, backend 1 must-fix fixed
- Must fix, fixed: the "Money returned" form could fill in 900.4000000000001, which the two-decimal rule would refuse. Test added.
- Fixed: a bunk name with a number in it stays text in the report's time column.
- Kept: the daily board has no GPS position, so its estimate still uses the assumed speed.

## Questions for the lead
- A trip without GPS still gets its arrival from an assumed speed of 38 to 52 km/h, different for each trip, and the page shows it as "Average speed". It was there before and is marked "Estimated automatically", but it also decides "Running late". Keep it, use one fixed speed, or show only the plan?
- The API lets an admin or Operations Head make a Trip Desk login for a 3PL customer; only the screen limits the choice to MRF, Apollo and Apollo DC. Should the server refuse it too? (Found in testing; permission rule, so not changed.)
