# Remove the leftover Milk customer from the dev fixtures

Branch `feat/remove-milk-leftover`, from `main` (0152c10). Short form: one seed file. Found by the requirements check on 2026-12-22: the client works with MRF, Apollo and Apollo DC only (Milk is separate), but the local seed still created a "Milk" customer.

No change to sign-in, roles, money rules, the audit log, stored data or packages.

## What changes
1. `server/seed/client-fixtures.ts` no longer creates a "Milk" customer when `pnpm seed` runs with the client fixtures. New local databases get only MRF, Apollo and Apollo DC.

## Kept on purpose
- `NAME_TAG` in `server/seed/excel-import.ts` still strips "milk" from the end of driver names in the old sheets ("Ravi Milk" becomes "Ravi"). It cleans names; it does not create a customer.
- The unit test in `lib/clients.test.ts` keeps a "Milk" row, because it checks that the client picker leaves it out.

## Questions for the lead
- A database already seeded before this change still has the "Milk" customer. Should it be removed from the live `sms_vms` database? That is a data delete on live, so it is left for you.

## Checks
- [x] Type check and lint (0 errors, 3 old warnings), 142 unit tests
- [x] `seed.ts client-customers` on a new, empty local database (port 27027, dropped afterwards) created MRF, Apollo and Apollo DC (under Apollo), and no Milk
- Not checked in a browser: no screen changes

## Checkpoint
- Self-review 2026-12-22: seed-only change, no must-fix. The comment in `scripts/seed.ts` was updated to match.
