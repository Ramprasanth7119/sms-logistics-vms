---
name: frontend-engineering
description: How screens are built in apps/web (Next 16 App Router, React 19, TanStack Query, react-hook-form + zod, the Warm bento design system, the offline engine). Use when writing or changing anything in apps/web/src/app (outside app/api), components, lib or styles, and as the standard the frontend-standards-reviewer checks against.
---

# Frontend engineering

`.claude/rules/frontend.md` is the short, binding form; this file says how to follow it. [REVIEW-CHECKLIST.md](REVIEW-CHECKLIST.md) is what the reviewer checks.

## Where things go
- Pages: `src/app/(app)/<area>/page.tsx` (office UI), `src/app/(account)` (driver's own portal), `src/app/(auth)` (sign-in). Keep a page thin: it composes components from `src/components/<area>/`.
- Shared pieces: `components/common` (Field, TextInput, PasswordInput, QueryError, tabs, form dialogs, status chips), `components/ds` (Warm bento primitives and charts), `components/ui` (base controls). Look there before writing a new one.
- Data hooks: `src/lib/api/*.ts` on top of `api()` from `lib/api/client.ts`; keys in `lib/api/keys.ts`.
- Formatting: `lib/format.ts` (`formatMoney`, `formatDate`, `formatDateTime`, `formatKm`).
- Offline: `lib/offline/` (Dexie database, command queue, sync engine, local API).

## Data
- Read with `useQuery({ queryKey: [...useTenantKey(), ...], queryFn: () => api<T>(path) })`; write with `useMutation`, then invalidate the keys the write affects. Server data is never copied into `useState`.
- Errors come back as `ApiError`; show them with `errorMessage(err)` or `QueryError`, never the raw response.
- Types come from `@vms/contracts`.

## Screens
- States: loading (skeleton the size of the content), error with retry, empty with the next action, offline where writes are possible.
- Forms: react-hook-form with the zod schema from contracts; labels on every input; errors linked by `aria-describedby`; Save disabled while pending.
- Permissions: hide what the role cannot do with `useCan()`; never rely on it for safety.
- Look: Warm bento tokens (`app/design-system/ds.css`); no hex colours in screens, and gradients, glass and shadows only through the tokens and card classes (blue glass, 2026-12-21); transform and opacity animation only, with reduced-motion fallback. Keep the existing UI unless the task asks for a change.

## Checking
Unit tests for logic in `lib/` (`*.test.ts`, vitest). For a screen, open it with agent-browser on the local dev server and the local database, at 1440 and 390 px, light and dark; check the console for errors.
