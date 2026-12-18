# Fix: guard hook tests fail on Windows

Status: done
Branch: fix/hook-tests-windows
Approved-by:

## Outcome
`npm run test:hooks` passes 28/28 on Windows as well as on Linux and macOS.

## Checks
1. `npm run test:hooks` on Windows 10, Node 22.23: 28 tests, 28 pass (before the fix: 28 fail).

## Reproduction and cause
On Windows, `npm run test:hooks` failed every case with `Cannot find module 'E:\E:\sms-logistics-vms\.claude\hooks\guard.mjs'`.
`guard.test.mjs` built the guard path with `new URL('./guard.mjs', import.meta.url).pathname`, which on Windows is `/E:/sms-logistics-vms/...`; node resolves that against the current drive and doubles it. The guard itself was fine: fed the same tool calls directly, it refuses a push to `main` and an `.env` read.
Fix: `fileURLToPath(new URL('./guard.mjs', import.meta.url))`, which gives a native path on every OS. The existing 28 cases are the regression test.

## Decisions
- Test file only; `guard.mjs` is unchanged.

## Questions for the lead

## Checkpoints
- 2026-12-17: `npm run test:hooks` 28/28. No app code changed, so typecheck, lint, unit tests and the reviewers do not apply.
