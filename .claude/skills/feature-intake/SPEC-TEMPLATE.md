# Spec templates

Copy one form into `docs/specs/<branch-with-dashes>.md`. Plain sentences; delete the guidance in italics.

## Short form (screen-only changes and bug fixes)

```markdown
# <Feature or "Fix: <symptom>">

Status: draft
Branch: feat/<name>
Approved-by:

## Outcome
<One sentence a tester can check: "On /trips at 390 px the filter bar wraps onto two lines and nothing scrolls sideways.">

## Checks
*At most 5. Each names the test, or the screen width and theme checked in the browser.*
1. …

## Reproduction and cause
*Bug fixes only: the steps or command that fail today, then the cause once found (Skill tool `diagnosing-bugs`), then the regression test.*

## Decisions
- …

## Questions for the lead
*Owner decisions met while building (sign-in, permissions, money rules, live database, Vercel, a new dependency, CI): the question and what was built meanwhile. Karthick answers them at the lead review. Empty is fine.*

## Checkpoints
```

## Full form

```markdown
# <Feature name>

Status: draft
Branch: feat/<name>
Approved-by:

## 1. Outcome
<One sentence: "An operations manager opens Fuel, sets a monthly limit of ₹45,000.00 for a truck, and an alert is raised when its fuel spend passes it.">

## 2. Goals and non-goals
- Goal: …
- Non-goal: … *(left out on purpose, and why)*

## 3. Actors and permissions
| Role | Can do | Gets |
|---|---|---|
| signed out | nothing | 401 |
| <lowest role, e.g. vendor_operator or driver> | … | 403 / read-only |
| <allowed role> | … | … |

## 4. Happy path
1. …

## 5. Contract
*No TBD, TODO, "?" or "etc." here.*
- Routes: `METHOD /api/v1/...`, `access`, body and query schemas (in `packages/contracts`).
- Collections and fields touched; new indexes with their names; any `scripts/migrate.ts` step (dry run first; the owner runs it on live).
- Audit events written.
- Screens and routes in `apps/web/src/app`.

## 6. Acceptance criteria
*Given/When/Then, one rule each, concrete values, at most 10, each naming its test.*
1. Given no session, when `GET /api/v1/...`, then 401. *(test: test/integration/<file>.test.ts "rejects signed-out")*
2. Given `operatorV1`, when …, then 403.
3. Given an invalid body, then 400 and the value is not echoed.
4. Given a valid create, then the stored document and its audit row are read back.
5. Given a tenant B id, then 404 and nothing changes.

## 7. Edge cases decided
| # | Case | Decision | Decided by | Test |
|---|---|---|---|---|

*"Decided by" is a file path, "developer <date>" or "owner <date>". Never the agent for money, sign-in, roles, the audit log or live data.*

Groups swept with nothing found: *(each EDGE-CASES.md group with "n/a: <reason>")*

Pre-mortem: *(one paragraph)*

## 8. Alternatives considered
1. <Option>: rejected because …
2. <Option>: rejected because …

## 9. Owner decisions
| # | Question | Blocks? | Answer |
|---|---|---|---|

## Changes after approval

## Questions for the lead
*Owner decisions met while building (sign-in, permissions, money rules, live database, Vercel, a new dependency, CI): the question and what was built meanwhile. Karthick answers them at the lead review. Empty is fine.*

## Checkpoints
*Written by the checkpoint skill: `Checkpoint: PASS <short sha> <date> <reviewers run>`.*
```
