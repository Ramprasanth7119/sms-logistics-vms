# Milk analysis for the admin

Branch: `feat/milk-admin-analysis` (stacks on `feat/milk-complete`, PR #43, which stacks on #40).

## Why

The owner, 2026-12-24: one person runs Milk on the Milk desk login. The admin does not run Milk; the
admin only wants to see how it is doing (profit, margins), the same way the admin looks at the
operations team's work. So the admin's menu had too much: all 19 Milk pages.

## What changes

- The admin's menu has one Milk entry, **Milk analysis** (`/milk/analysis`), admin only.
- The page is read only, for the last 30 or 7 days:
  - income, operating cost, margin, margin %, cost per km, vehicles at a loss;
  - income, cost and margin per day (chart, with a table view);
  - margin by client, the five lowest-margin routes and vehicles;
  - how the Milk work is running: trips completed, on time, cold chain incidents, average mileage,
    average driver score, empty running, documents due;
  - the Shreeja bill check result on the sample statement.
- Links on the page go to the full profit page, the bill check, the role preview and the roadmap.
  The other Milk pages are not in the admin's menu but still open by address.
- The Milk desk is unchanged: its full Milk menu, and no admin pages (it is sent back from
  `/milk/analysis`).
- Desk search now lists the desk's own pages, like its menu. Without this, taking the Milk pages out
  of the admin menu would also take them out of the Milk desk's search.
- The large rupee totals in the figure tiles show in lakh and crore, so they fit on a phone.

Same demo data as the other Milk pages: built in the browser, nothing read from or saved to the server.

## Checks

- `npx tsc --noEmit -p .`, `npx eslint src`, Milk and menu unit tests.
- Browser, local demo database, 1440 and 390 px: admin menu shows only Milk analysis; the page loads
  with no page errors and no sideways scroll; the Milk desk keeps its menu and is sent back from
  `/milk/analysis`.

## For Karthick to decide

- Should the admin still be able to open the other Milk pages by address, or be sent to Milk
  analysis? (Kept open for now.)
