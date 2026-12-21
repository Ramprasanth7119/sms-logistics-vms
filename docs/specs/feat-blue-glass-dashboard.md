Status: approved
Branch: feat/blue-glass-dashboard (from main 0191963; backup of main before it: backup/ui-main-2026-12-21)
Approved-by: Karthick (lead), 2026-12-21
Form: short (screens and theme only; no API, database or permission change)

## Outcome
The client asked for a clear, number-first, modern glassy dashboard in blue, close to the old UI's feel. Every screen takes the new colours and font. Only the dashboard, the analytics page and the reports page change layout.

## Plan
- Theme, every screen, colours and font only: blue brand (#2563eb) in place of orange; cool blue-grey neutrals; a soft blue gradient canvas; glass cards (translucent white, blur, white edge, soft blue shadow); the navy gradient sidebar of the old UI; navy dark theme. Font: Geist (one family, tabular figures) in place of Urbanist + Inter. Done in the two token files (`styles/theme.css`, `app/design-system/ds.css`), so layouts stay as they are.
- Dashboard: a row of four big-number cards (trips this month, distance, revenue or trucks available, trucks on the road; the first in the blue gradient), then the trips chart beside a fleet-status donut, then lanes, the board and revenue, then live tracking across the width. Same data (`/dashboard/overview`); the existing cards are reused.
- Analytics: the same four-card row on top (revenue, profit, trips, utilisation); the charts below are unchanged.
- Reports: the report's totals as a row of number cards above the table.

## Checks
1. Typecheck, lint, unit tests pass.
2. Dashboard, analytics and reports at 1440 and 390 px, light and dark: no errors, no sideways scroll, no empty grid cells, numbers readable.
3. Trips, vehicles and the trip page keep their layout; only colours and font change.

## Decisions
- The client's brief overrides the Warm bento rules against gradients and glass; `.claude/rules/frontend.md` is updated to match.
- Geist over Inter: an enterprise sans with tabular figures, one family for text and numbers.
- No new dependency (Geist comes from `next/font/google`, the fonts already load that way).

## Checkpoints
- 2026-12-21 (lead session): typecheck clean; lint 0 errors (1 warning, already there); unit 102/102. Browser: dashboard, analytics, reports at 1440 and 390, light and dark, no sideways scroll, no page errors; trips and vehicles keep their layout. A 13-character exact total ("₹12,34,56,789") fits the narrowest report card. Frontend reviewer: must-fix items fixed (hero gradient now ends on #0369a1 for white text; dark-mode blue fills carry navy text because white on #3b82f6 is 3.7:1; empty legend rows use ink-3; cards no longer blur the canvas behind them, and the canvas is a fixed layer instead of a fixed background, for scroll speed). Not checked: the dashboard as a user without finance access (grid logic read, not seen).
