# Figure cards readable on an office TV

Branch `feat/tv-readable-cards`, on top of `main` (c64b7d9). Asked by the client through Karthick on 2026-12-24: make the card labels bigger ("Trips this month", "Unbilled"), so people looking at the app on a TV can see what each number is and decide from it.

## What was wrong
The labels were 14 px in the faint grey at every screen size, and the figures stopped growing at 24 px (payments) and 40 px (month). On a 1920 px TV most of each card was empty.

## What changed
1. **Label, figure, unit and note grow with the card.** Nothing is sized by screen: a wide card gets large text, a narrow one (laptop, phone) stays close to what it was.
2. **Labels use the stronger text colour**, medium weight, and wrap to a second line instead of being cut off with dots.
3. **The change chip (+5.0%) moved beside the figure**, so the label has the full width of the card.
4. **"(part of billed)" moved from the label to the small line** on Partially billed and Overdue. The meaning stays: those amounts are already inside Billed.
5. **Figures in a row stay level** whatever wraps under or over them.
6. **Screen size (Large, Extra large) makes these cards bigger too** (`--figure-scale` in `theme.css`). Without it the wider sidebar made them slightly smaller.
7. Phones: a crore amount in a two-column tile was cut off; it now fits.

| Screen | Payment label / figure | Month label / figure |
| --- | --- | --- |
| Before, every size | 14 / 24 px | 14 / 24 to 40 px |
| Phone 390 | 15 / 22 | 16 / 24 |
| Laptop 1440 | 15 / 24 | 17 / 32 |
| TV 1920 | 23 / 36 | 26 / 49 |
| TV 1920, Screen size Large | 25 / 37 | 30 / 54 |
| TV 3840 (4K) | 36 / 58 | 42 / 81 |

The cards are shared parts (`components/ds/kpi.tsx`, `components/common/kpi.tsx` SummaryStrip), so Analytics, Reports, Trips, Advances, Alerts, Billing, Expenses, Fuel, Maintenance, Drivers, GPS, Offline data and the Milk pages get the same labels. No data, API or permission change.

## Not changed
The finance dashboard and Documents cards (`KpiCard`), the Detailed figures page (`KpiStrip`), and the charts and lists lower on the dashboard keep their sizes.

## Browser check
Local server and throwaway database, admin login: dashboard at 390, 1024, 1280, 1440, 1920, 1967 and 3840 px, dark and light, sample and real figures, Screen size Large and Extra large. The other screens at 390 and 1967 px, and Billing, GPS, Maintenance, Reports and Analytics also at 1440 px. No sideways scroll, no cut-off figure, 0 page errors.
