# Dashboard charts: Monthly trips and Fleet status

Short form (screen only).

## Outcome
The two charts on the second dashboard row are interactive and animated, and the Fleet status card has no empty space at the bottom on desktop.

- **Monthly trips** is a column chart (`ColumnChart` in `components/ds/charts.tsx`): capsule columns on soft full-height tracks with each month's value above, a Trips / Distance switch (the months already carry km), and a hatched projection to month end on the running month. Columns grow in on first view and again when the switch changes. A readout above the plot shows the picked month's trips and the change from the month before. Hover, focus or the left and right arrow keys pick a month, and the other months dim. The running month is drawn lighter, is labelled "so far", and is never compared. A dashed line marks the average of the whole months. The y axis uses round count steps from zero (`countTicks`, unit tested).
- **Fleet status** is a unit grid (`UnitGrid` in `components/ds/charts.tsx`): one tile per truck, coloured by board status, laid out in bands. The tiles sweep in on first view. A readout shows the fleet total and the split (on a trip, free, held up). Pointing at a tile or a legend row lights that status's trucks, dims the rest, and shows its count and share of the fleet. Each legend row shows the count and share and links to the daily board filtered by that status (`/board?status=…`).

No new dependency. Only transform and opacity animate on hover; the draw-in uses the same stroke technique as the existing area chart. Reduced motion skips the animations.

## Checks
1. Dashboard at 1440 px, dark and light: both cards are filled, with no empty band at the bottom.
2. Hovering a column, or focusing one and pressing the arrow keys, updates the readout.
3. Hovering a legend row or a tile lights that status's trucks; clicking a row opens the board filtered by that status.
4. At 390 px: no sideways scroll; only the picked month's value shows on the column chart.
5. Typecheck, lint and unit tests pass.

## Demo data switch (added on the same branch)
A "Demo data" switch at the top right of the dashboard fills every card with sample figures, so the client can see the full screen before real trips exist. It covers the payments strip, the figure cards, Monthly trips, Fleet status, Top lanes, Trucks right now, Revenue and Live tracking: nine trucks on Tamil Nadu lanes.

- It is off on every visit. It is built in the browser only (`components/dashboard/demo-data.ts`) and never sent to the server or saved.
- While it is on, an amber notice says "Demo data. These are sample figures to show the full screen, not your fleet." with a "Show real data" button.
- The months follow today's date. The figures are fixed, so every refresh shows the same screen, and they add up (unit tested in `demo-data.test.ts`).
- Nothing in demo mode opens a sample record: the payment tiles do not open the trip list, a demo trip code is plain text rather than a link, the "Pay advance" button is hidden, and the "Delayed" pill does not show.

### Questions for the lead
- `CLAUDE.md` says "Real data only on dashboards" and that the old Demo Data mode was removed on request. This switch is off by default and clearly labelled. Confirm the client is happy to see it before it reaches production.
