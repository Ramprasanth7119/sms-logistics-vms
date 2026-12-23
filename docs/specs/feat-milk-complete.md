# Milk: the rest of the Fleet Intelligence features

Branch `feat/milk-complete`, stacked on PR #40 (`feat/milk-command-center`, at `a0b2ff6`). Merge #40 first.

## What

The six Fleet Intelligence features that #40 did not bring over. All of them work on the Milk demo data
and keep what is typed or marked **in this browser only**: nothing is sent to the server, no record or
reading changes, and nobody is called or messaged.

| Feature | Where | What it does |
| --- | --- | --- |
| Data entry | New page **Add entries** `/milk/entries` | Three forms: diesel bill, reefer reading, trip odometer. Each checks for typing slips first (numbers, ranges, tank size, closing km after opening km, no future reading time) and says what is wrong in plain words. Saved entries are listed with who typed them, and can be removed. |
| Breach response | Cold chain (incident table, new "Response" column) and Alerts (temperature and route-deviation alerts) | "Respond" opens a side panel: acknowledge, hand to a person (roles such as plant supervisor or fleet manager, not real contacts), add notes, close and reopen, with the history. Both pages use the same breach key (vehicle + start), so a response made on one shows on the other. |
| Demo scenarios | "Demo day" switch on the Command Center and on Rules and targets | Typical weekday, cold-chain incident day, monsoon disruption. Every Milk page rebuilds from the chosen day; the demo note says which day is shown. |
| Print to PDF | Daily report, Milk reports, Roadmap | "Print / PDF" prints in the light theme (dark ink on white), then puts the dark theme back. The sidebar, top bar and buttons are left out by the app's existing print styles. |
| Role preview | New page **Role preview** `/milk/roles`, admin only | Which Milk pages the admin, a Milk desk, an MRF or Apollo desk and other logins get, worked out with the same rules the menu and the address guard use (`deskMayOpen`, `access.ts`), so it cannot drift. A preview only: it changes no login or permission. |
| Roadmap | New page **Roadmap** `/milk/roadmap`, admin only | Built (on demo data), next (no paid service, effort in days) and paid add-ons with indicative monthly and one-time costs, checked 2026-12-18 and marked "verify before quoting". Adjusted for SMS VMS, which already has a server, database and logins. |

## Who sees what

- No permission or role changes. `canSeeMilk` and `canSeeMilkMoney` are unchanged.
- Add entries: everyone who sees Milk (the admin and a Milk desk).
- Role preview and Roadmap: admin only. They join `MILK_MONEY_PATHS` (now commented as "admin-only Milk pages"), so the menu hides them from a Milk desk and the desk address guard sends it back.
- The admin-only "No access" text now reads "This page is for the admin login only." (it covered only the two money pages before).

## Files

- New: `lib/milk/entries.ts`, `lib/milk/response.ts`, `lib/milk/roadmap.ts`, `components/milk/{entries,breach-response,scenario-switch,print-button,roles,role-preview,roadmap}.tsx|ts`, routes `milk/{entries,roles,roadmap}/page.tsx`.
- Changed: `lib/milk/decisions.ts` (scenario, entries and response stores, same localStorage pattern), `lib/milk/clock.ts` (one view per day and scenario), `components/milk/milk-page.tsx` (follows the chosen scenario; demo note wording), `cold-chain.tsx`, `alerts.tsx`, `nav.ts` (3 menu items), `access.ts` (2 admin-only paths), 4 route files (header buttons).
- No new npm packages. No server, API, database, CI or Vercel change.

## Checks

From `apps/web`, node_modules linked to `E:\wt\vms-desk` (main + Milk, fresh `@vms/*` builds):

- `npx tsc --noEmit -p .`: 0 errors
- `npx eslint src`: 0 errors (3 warnings, all in files this branch does not touch)
- `npx vitest run --project unit --testTimeout=60000`: 33 files, 227 tests pass. New tests: entries (9), response (4), role preview (3), scenario parsing (1), scenario views (2); menu and access tests extended for the three new pages.

Not run: a browser check. Memory on the build machine was too low for a second dev server, so the pages
have not been opened in a browser yet. CI builds the app on the PR.

## Decisions for Karthick

1. **Save entries and responses for real?** Today they stay in the browser. Saving them needs new fields on the server (diesel, reefer reading, odometer, breach response), which is a schema change: not done here.
2. **Who may switch the demo day?** Anyone who sees Milk can, in their own browser. Admin only instead?
3. **Role preview and Roadmap admin only?** Done that way because the roadmap shows add-on costs. Say if the Milk desk should see the roadmap without the costs.
4. **Assignees are roles, not people.** Real names and phone numbers would come from the drivers and users lists when this goes live.
5. **Print in the light theme.** The Milk print button switches to light while printing. The app's other print buttons (report runner) do not; worth making them match?
