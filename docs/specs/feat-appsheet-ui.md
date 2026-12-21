# Big-screen Fleet look

Status: in review
Branch: feat/appsheet-ui
Approved-by: team lead approved the Fleet Intelligence look; the rest is for Karthick at the lead review

## Outcome
The app is easy to read on the large LED screen in the SMS Logistics office. It has the look of the Fleet Intelligence app: flat colours, few colours, no blur and no glow. It is interactive, and the maps have a Satellite view.

## What changed
Screen only. No API, database, permission or money rule changed.
1. New look. Font: Figtree. Light mode: grey page (#f3f4f6), white cards, blue accent (#2453c4), white sidebar. Dark mode: navy page (#050a18), cards (#0b1428), sidebar (#081022), accent (#5cb0ff). No gradients, glow or blur. The default theme is dark.
2. Sign-in pages keep the old look exactly. They use the `.vms-auth` class and `src/styles/auth-legacy.css`.
3. Big-screen size. Text sizes and layout widths moved from px to rem. The root font size grows by itself on wide screens: 1800px and up = 18px, 2300px and up = 21px, 3000px and up = 26px. New "Screen size" setting: Auto, Normal, Large (meeting-room TV), Extra large (LED wall). It is in Settings > Appearance and in the theme menu. It is saved in the browser (localStorage) and set as `data-screen` on `<html>` by an inline script, so the page does not flash.
4. A full-screen button in the top bar (large screens only), to show the app full screen on a TV or LED wall.
5. Map / Satellite switch on Live tracking, Trip view and Geofences. Satellite uses Esri World Imagery tiles with place names. It needs no API key. The choice is saved in the browser. The tile address can be changed with `NEXT_PUBLIC_SATELLITE_TILES`. The report-only Content-Security-Policy in `apps/web/next.config.ts` now allows the satellite tile host.
6. Calm mouse feedback: buttons press in a little, clickable cards lift a little on hover, table rows highlight, and a small ring shows where you click. All of this is off when the computer asks for reduced motion.
7. Auto-call lines on trips are not changed (they are a simulation).

## Checks
1. Type check: pass. Lint: 0 errors. Unit tests: 135 of 135 pass.
2. Screenshots on the local test database at 1440, 1920, 2560 and 390 px, in light and dark.
3. Production build: `next build` passes (run on the local test settings, 2026-12-21).

## Decisions
- No new npm package was added.

## Questions for the lead
- This replaces the "Warm bento" look that the project rules say to keep. The team lead and the client asked for the new look. Please confirm.
- Esri satellite images: free use without a key. The terms for commercial production use are not confirmed. Should we keep it, switch to a paid provider with a key, or hide the Satellite option in production?
- CSP: one new image host (server.arcgisonline.com) was added to the report-only policy. OK?
- Default theme is dark for everyone. OK?

## Second round (after review on the laptop)
- Menu stays dark slate in light mode too (`#373e4c`, as in the Fleet app); light page is a soft grey-blue (`#e6eaf0`) so white cards stand out.
- No auto growth on laptops and desktops: the screen grows on its own only from 2600 px wide (4K). TVs can still pick Large / Extra large.
- Buttons back to Fleet size: 40 px round icon buttons, 64 px top bar.
- Summary cards on every page carry an icon in a tinted square (Fleet KPI style).
- Mouse pointer: a soft ring that wraps the button under it, with a small burst on click; off on touch screens and with reduced motion; Halo / Plain switch in Settings, Appearance.
- Dashboard live tracking is now the real map with the Map / Satellite switch: all trucks on a trip as dots, a short list (truck, route, speed or status); picking a truck shows its route. Driver, payload, papers and mileage moved off the dashboard (still on the truck pages).
- The 11 pages under "More" are hidden from the menu for now; they still open from search or their address.
- Checks: tsc 0, lint 0 errors (3 old warnings), unit 135/135; screenshots at 1920, 1366, 1024, 768, 390, light and dark, no sideways scroll.

## Checkpoints
Checkpoint: PASS b36d66d 2026-12-21 frontend-standards-reviewer (x2) 6 must-fix fixed
- Judgement items answered: Sheet view scale starts at 1 and corrects after mount (one quick resize on very large screens, no breakage); dark default confirmed by the client; DESIGN-SYSTEM.md 2.2 ("never navy") is superseded by this look, listed for the lead.
Checkpoint: PASS 5a18ec3 2026-12-21 frontend-standards-reviewer (x2) 2 must-fix fixed
- Fixed: invalid menu text class; dashboard map re-fitting on every refresh. Judgement items kept as is: halo sizes in px (decorative, sized by script); halo re-checks reduced motion only when the setting changes.
