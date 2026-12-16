# Testing rules (always apply)

- A change is finished when a test would have failed before it, or, for a screen, when it was checked in the browser.
- Unit tests sit next to the code as `*.test.ts` (`apps/web/src`, `packages/*/src`). API tests live in `apps/web/test/integration/` and call the real router through the signed-in clients of `world.ts` on an in-memory MongoDB.
- An endpoint test covers: no session (401), a low-privilege role such as `operatorV1` or `driverA` (403), invalid input (400 without echoing the value), another tenant's id (404, tenant B), and success.
- When a change writes, read the stored documents back (and the audit row where one is written), not only the HTTP response.
- Never add `.skip`, `.only`, `.todo`, `eslint-disable` or `@ts-ignore`, and never loosen an assertion to get green. If a test is wrong, say why.
- Tests do not depend on order, the clock or the network.

## Which checks to run (fast first)
- Before "done": `npm run typecheck`, `npm run lint`, and the unit tests of what you touched (`npx vitest run <file>` in `apps/web`, or `npx vitest run --project unit`).
- Integration tests (`npx vitest run --project integration` in `apps/web`) only when server code changed, and only the files that cover it.
- The full production build and the whole integration suite run in CI on the pull request; do not run them locally on every change.
