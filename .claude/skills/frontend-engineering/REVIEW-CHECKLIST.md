# Frontend review checklist

Each item is must-fix when broken, unless marked (judgement).

1. Server calls go through `api()` or a `lib/api` hook; no direct `fetch` in a screen.
2. Server data lives in TanStack Query with a tenant-first key from `lib/api/keys.ts` / `useTenantKey()`; it is not copied into `useState`.
3. A mutation invalidates every query its write changes.
4. Request and response types come from `@vms/contracts`, not hand-written copies.
5. Every data view has loading, error (`QueryError` or equivalent) and empty states; offline where the screen writes.
6. Forms use react-hook-form with the contracts zod schema; every input has a label; errors are tied with `aria-describedby`; submit is disabled while saving.
7. Actions a role cannot do are hidden with `useCan()`.
8. Money shown with `formatMoney` (or chart `short()`), never summed with `Number`/`parseFloat`; dates with `formatDate`/`formatDateTime`.
9. No `dangerouslySetInnerHTML`; redirects only to in-app paths (`safeNext`).
10. No personal data (phones, licence numbers, bank details) shown unmasked in lists or put in URLs.
11. Styles use the blue glass tokens: no hex colours in screens, and gradients, glass and shadows only through the tokens and card classes, never added in a screen.
12. Animations move only `transform` and `opacity`, have a reduced-motion fallback, and every framer-motion element has an `initial`.
13. No layout redesign the task did not ask for; new non-daily pages go under "More".
14. A grid or flex child holding a measured chart or long text has `min-width: 0`; nothing scrolls sideways at 390 px.
15. Controls are reachable by keyboard and icon-only buttons have an `aria-label`.
16. Logic added to `lib/` has a unit test; a changed screen was checked in the browser (say where in the report).
17. (judgement) A new component duplicates one in `components/common`, `components/ds` or `components/ui`.
18. (judgement) A page file grows past one screen's worth of logic; split it into `components/<area>/`.
