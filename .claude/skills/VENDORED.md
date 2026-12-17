# Vendored skills

These skills are copies, not installs, so an upstream change can never silently change how Claude behaves in this repo. To update one, open a pull request that shows the upstream diff and keeps the repo note at the top of each `SKILL.md`.

| Skill here | Upstream path | Changes made here |
|---|---|---|
| `grilling` | `skills/productivity/grilling` | Note on question limits and owner decisions |
| `domain-modeling` | `skills/engineering/domain-modeling` | Note on where the glossary, ADRs and client facts live |
| `tdd` | `skills/engineering/tdd` | Override: read stored documents back after a write (`.claude/rules/testing.md`); test commands and locations |
| `codebase-design` | `skills/engineering/codebase-design` | Note on this repo's module seams |
| `two-axis-review` | `skills/engineering/code-review` | Renamed (Claude Code ships its own `/code-review`); spec location and standards files; note that `checkpoint` uses only its Spec brief |
| `diagnosing-bugs` | `skills/engineering/diagnosing-bugs` | Note: agent-browser or the existing Playwright suite, no new browser scripts; never the live database; never print `.env` values |

Every file other than the repo note and the precedence line at the top of each `SKILL.md` is upstream's text, unchanged.

- Source: https://github.com/mattpocock/skills
- Commit: `6f7f7831a625f040a8e06a0e7954826b87ce775a` (25 Nov 2026, plugin version 1.3.2)
- Licence: MIT, copyright 2026 Matt Pocock. Full text in `LICENSE-mattpocock-skills`.
- First copied on 27 Nov 2026 into another project after reading every file for unsafe instructions (none found); brought into this repo on 16 Dec 2026 with the repo notes rewritten.

Not copied, on purpose: the issue-tracker flow (`to-spec`, `to-tickets`, `implement`, `implement-spec`, `triage`, `wayfinder`, `setup-matt-pocock-skills`). `feature-intake` covers the same ground here.

Compare with upstream:
```sh
gh api "repos/mattpocock/skills/compare/6f7f7831a625f040a8e06a0e7954826b87ce775a...main" --jq '.files[].filename' | grep -E 'grilling|domain-modeling|/tdd/|codebase-design|code-review|diagnosing-bugs'
```
