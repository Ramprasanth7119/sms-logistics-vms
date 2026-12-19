# Fuel and FASTag cards with combined statement reports

Status: built, checkpoint passed
Branch: feat/fuel-toll-cards
Approved-by: Ramprasanth (asked to proceed with recommended defaults), 2026-12-17

## 1. Outcome
A fleet manager sets up each fuel card and FASTag once against a vehicle, enters bunk and toll statement lines by card number, each line lands on the vehicle that held the card that day, and one combined fuel report and one combined toll report show totals per vehicle and card.

## 2. Goals and non-goals
- Goal: `cards` plus `card_assignments` history, manual statement entry, two reports with the existing CSV/xlsx export.
- Non-goal: importing bunk statement files (manual entry is fine for now); deleting cards (deactivate instead, history is kept).

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| driver, vendor_operator | nothing here | 403 |
| operations_manager, viewer with fuel.read | read cards, fuel report | read-only |
| tenant_admin, finance_manager (fuel.approve) | create/update/move cards, enter fuel lines | write |
| the above plus finance.create | enter toll lines | write |
| finance.read | toll lines list, toll report | read |

## 5. Contract
- Routes: `GET /cards`, `GET /cards/:id` (fuel.read); `POST /cards`, `PATCH /cards/:id`, `POST /cards/:id/assign`, `POST /card-statements` (fuel.approve; toll lines also finance.create); `GET /card-statement-lines` (fuel.read; toll kind needs finance.read). Schemas in `packages/contracts/src/cards.ts`.
- Collections: `cards` (unique `cards_number_uq` tenant+type+number), `card_assignments` (`card_assignments_open_uq`, one open holding per card), `card_statement_lines` (`csl_key_uq` duplicate guard). `fuel_transactions` gets `cardId` and `cardNumber` (no index: nothing queries fuel by card; removed in the lead review). All new collections: no migration needed.
- Audit: `card.created`, `card.updated`, `card.assigned`, `card.statement_line_saved`, `card.statement_line_matched`.
- Reports `fuel_by_card` (fuel.read) and `toll_by_card` (finance.read) in REPORTS.
- Screen: `/cards` under More.

## 6. Acceptance criteria
1. Signed out 401; operatorV1, driverA 403 on card writes (test: cards.test.ts "rejects signed-out...").
2. Create stores card, holding and audit row; duplicate number 409 (test "creates, reads back").
3. Another tenant's card 404 (test "hides cards from another tenant").
4. A line resolves to the holder on its date, half-open ranges (domain cards.test.ts; test "resolves a fuel line").
5. Unknown card or no holder: saved with flag, no fuel record (test "flags an unknown card").
6. Duplicate line or bill: reported, nothing written (test "guards duplicates").
7. Toll line creates a toll-category finance entry (test "puts a matched toll line").
8. Both reports total exactly and export (tests under "combined reports").

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|
| 1 | Card number format | Stored without spaces/dashes, upper case | developer 2026-12-17 | domain normalizeCardNumber |
| 2 | Statement date only | Fuel fill at 00:00 tenant time unless `time` given | developer 2026-12-17 | resolves a fuel line |
| 3 | Unmatched line later gets a card | Re-matched when the card is added or moved | developer 2026-12-17 | gives an earlier unmatched line |
| 4 | Moving back before the current holding | Refused | developer 2026-12-17 | moves a card |

Decisions: toll lines go to finance entries as submitted expenses (finance posts them); fuel lines are normal fuel records (approved at once for approvers).

## Questions for the lead
- Permissions: no new permission added. Cards use fuel.read / fuel.approve; toll entry also needs finance.create. A dedicated `card.manage` is your call.
- Cards are tenant-wide (not per fleet); a vendor-scoped user sees the card but not the registration of another fleet's vehicle.
- Unmatched lines are visible only to tenant-scope users.
- Browser check not run (no live database).

## Checkpoints
Checkpoint: PASS 4d62d45 2026-12-17 self-review (subagent) 0 must-fix fixed
