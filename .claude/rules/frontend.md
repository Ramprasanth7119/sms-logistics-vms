---
paths:
  - "apps/web/src/app/**"
  - "apps/web/src/components/**"
  - "apps/web/src/lib/**"
  - "apps/web/src/styles/**"
---

# Frontend rules (apps/web)

Next 16 App Router, React 19, TanStack Query 5, react-hook-form with zod, Tailwind 4. This Next.js has breaking changes from older versions: check `node_modules/next/dist/docs/` before using an API you are unsure of (`AGENTS.md`).

## Keep the UI
- The client's rule: never redesign on your own initiative. Change a screen only when the task asks for it, and keep the rest as it is.
- New non-daily pages go under "More" in the sidebar (`components/shell/nav.ts`).

## Data
- Call the server only through `api()` in `lib/api/client.ts` (or a hook in `lib/api/*.ts` built on it). Never call `fetch` directly from a screen.
- Server data lives in TanStack Query. Do not copy it into `useState`. Keys come from `lib/api/keys.ts` and start with `useTenantKey()`, so one change refreshes every view.
- Request and response shapes come from `@vms/contracts`; never hand-write a second type for them.
- Offline: driver and field writes go through the offline engine (`lib/offline/`); a screen that writes while offline must show the queued state, not an error.
- Permissions: show or hide actions with `useCan()`; the server checks again, so the UI check is only convenience.

## Design system
- New screens use the Warm bento kit: `components/ds/*` (primitives, charts) and the tokens in `app/design-system/ds.css`. Reuse a primitive before writing a new one; fix a primitive in place rather than restyling it in one screen.
- Colours, radii, glass and motion come from the tokens. The look is blue glass (client brief, 2026-12-21): the gradient canvas, glass cards, the navy sidebar and the blue hero figure live in the tokens and the `.ds-card`, `.vms-card` and `.ds-stat--hero` classes. No hex values, new gradients or extra shadows in screens.
- Animate only `transform` and `opacity`. Every framer-motion element has an `initial` that matches its `animate`. Respect reduced motion.
- Lay out by the room the container really has (the dashboard uses an inline-size container); a grid child that holds a measured chart needs `min-width: 0`.

## Screens
- Every data view has loading, error (`QueryError`), empty and, where it applies, offline states.
- Forms: `Field` with labelled inputs, errors tied with `aria-describedby`, the submit button disabled while saving. Password fields use `PasswordInput`.
- Money is a decimal string: show it with `formatMoney` or the chart helpers' `short()`, never by hand and never through `parseFloat` for sums. Dates show with `formatDate` / `formatDateTime` in the tenant's time zone.
- No `dangerouslySetInnerHTML`. Redirect only to in-app paths (`safeNext`).
- Check a changed screen at 1440 and 390 px, light and dark, with agent-browser.

## Detail
`.claude/skills/frontend-engineering/` holds the longer standard and the review checklist. It never relaxes this file.
