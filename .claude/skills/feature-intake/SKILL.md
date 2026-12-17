---
name: feature-intake
description: First step before writing or changing feature or bug-fix code in this repo. Use whenever the user asks to build, add, make, change, implement, wire up or fix anything under apps/web or packages/ (a screen, an API route, a collection, a report, a cron job, an import), even from a one-line prompt, and whenever the intake reminder says "run feature-intake". It finds the edge cases the request did not mention, asks a few focused questions with recommended answers, and writes a short spec in docs/specs/ that the checkpoint reviews against.
---

# Feature intake

Think like a solution architect before writing code, but keep it short: the spec exists so the work and the checkpoint have something to check against, not as paperwork.

**Precedence:** `CLAUDE.md` and `.claude/rules/*.md` win over this skill. Client facts and answers are in `docs/mrf-data-audit.md` and `docs/reference/`; backend conventions in `apps/web/src/server/PORTING.md`.

Nothing blocks code before the spec exists (the guard only reminds), but write the spec first anyway: it is cheaper than rework.

## Where the spec lives
`docs/specs/<branch name with every / replaced by ->.md`. Branch `feat/fuel-limits` writes `docs/specs/feat-fuel-limits.md`. On `main`? Create a branch first: `git switch -c feat/<short-name>` (or `fix/<name>`).

## Pick the size
- **Short form** (most work): a change only to screens (`apps/web/src/app`, `components`, `lib`, styles) with no server, contracts or permissions code, or a bug fix. Use the short form in [SPEC-TEMPLATE.md](SPEC-TEMPLATE.md): outcome, at most 5 checks, decisions. No edge-case agent, no grilling; ask a real open question in one line with a recommended answer.
- **Full form:** anything that adds or changes an API route, a collection or index, a permission, money, an import, a cron job, sync or tracking. Follow the procedure below.

## Full procedure
1. **Outcome.** One sentence a tester can check without asking: an API response, a screen state or a stored document. If it is really two features, propose the split now.
2. **Look things up silently.** Read the relevant `.claude/rules/*.md`, the module or screen you will touch and one caller of each. Note every assumption the code already settles, with the file path. Never ask what the repo answers.
3. **Actors.** Every role that can see or do this (`packages/permissions/src/roles.ts`: tenant_admin, operations_manager, fleet_manager, finance_manager, vendor_admin, vendor_operator, driver, viewer), the lowest-privilege one, the signed-out visitor, and system actors (the daily cron, the offline phone, a GPS device, the Excel import).
4. **Happy path** in 3 to 7 steps from the user's point of view.
5. **Edge cases.** Use the Agent tool with `subagent_type: "edge-case-analyst"`, giving it the outcome, actors, happy path, the files you read and the path of [EDGE-CASES.md](EDGE-CASES.md). Add anything you noticed yourself.
6. **Classify** every finding: **Decided** (an existing rule or pattern settles it; cite it), **Ask the developer** (product behaviour with a default), **Owner decision** (sign-in, roles and permissions, money rules, the audit log, deleting data, a live database step, a dependency, CI), or **Out of scope**.
7. **Ask** with the Skill tool `grilling`: first print `ASSUMPTIONS I'M MAKING:` with the decided items; then numbered one-line questions, each with `Recommended: <answer>, because <reason>.`; end with "Reply `ok` to accept every recommendation, or `3: no, …` to change one." At most 7 questions. List owner decisions separately so they are seen, not guessed.
8. **Write the spec** from [SPEC-TEMPLATE.md](SPEC-TEMPLATE.md), run [QUALITY-GATE.md](QUALITY-GATE.md), show the path and a short summary.
9. **Approval.** When the developer says the spec is right (in chat is fine), set `Status: approved` and `Approved-by: <name>, <date>`. Never approve while a blocking owner decision is open.

## Then
Build with the Skill tool `tdd`; `frontend-engineering`, `backend-engineering` and `database-engineering` apply to their folders. Before saying the work is done, and before a push, run the Skill tool `checkpoint`. Do not start review agents at any other time.

## Changing a spec later
Small differences found while building go under `## Changes after approval`. If the behaviour, contract or a permission turns out wrong, set `Status: draft`, show the change, and get approval again.
