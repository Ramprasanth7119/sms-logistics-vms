# Integrate Ram's PRs #11-#26 into the blue glass main

Status: in review
Branch: feat/integrate-ram-ui
Approved-by: Karthick (lead), 2026-12-21: "Ours + Ram's features"

## Outcome
`main` carries Ram's open work (#11-#24 features and fixes, #18, and the features of #26) inside the blue glass look of #25. Where #26 restyled the app (the flat Fleet / AppSheet look), ours wins; its features are kept and restyled to our tokens.

## Plan
1. Merge #18 (clean) and the #11-#24 stack (top branch `fix/lr-at-loading-client-filter`); one conflict in `analytics-screen.tsx`, both sides kept.
2. Merge #26 (`feat/appsheet-ui`): every conflict resolved to ours; then re-take from #26 only its features.
   - Kept: text sizes in rem and the Screen size setting (Auto, Normal, Large, Extra large; auto growth from 2600 px), the full-screen button, the Map / Satellite switch, the live map with a truck list on the dashboard, button press, card lift, pointer halo and click ring, nav icons and the active marker, the 11 More pages hidden from the menu, dark as the default theme (the client's choice).
   - Not taken: Figtree, the flat palette and slate menu, smaller corners, boxed chips and inputs, underline tabs, uppercase menu headings, bordered top-bar buttons, `auth-legacy.css` (sign-in uses the blue look).

## Checks
1. Typecheck clean; lint 0 errors; unit tests pass; integration tests pass.
2. Browser: dashboard, analytics, reports, trips, appearance, sign-in at 1440 and 390, light and dark; dashboard at 1920 with Extra large; Satellite on the dashboard map.

## Decisions
- Dark stays the default theme for everyone: the client chose it through Ram (#26).
- The payments strip from #12 stays above the dashboard's four figures.

## Questions for the lead
- #26's own questions still stand: Esri satellite imagery for commercial use (no key, terms unconfirmed), and the CSP host `server.arcgisonline.com`.

## Checkpoints
- 2026-12-21 (lead session): typecheck clean; lint 0 errors, 3 warnings, all already on Ram's branch (import-wizard unused imports, trip-sheet compiler note); unit 135/135; integration 300/301 in the full run, the one failure (`phase6-imports` fuel import in parts, 15.6 s) passes 6/6 alone, a timing flake under load. Browser checks above done; no sideways scroll, no page errors.
