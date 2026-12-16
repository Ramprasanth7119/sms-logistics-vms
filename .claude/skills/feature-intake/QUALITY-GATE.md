# Quality gate (full form)

Check each before showing the spec; fix the spec, not the list.

1. The outcome is one sentence naming something observable: a response, a screen state or a stored document.
2. Every acceptance criterion is Given/When/Then, covers one rule, uses concrete values and names its test.
3. API work has criteria for: no session (401), a low-privilege role (403), invalid input (400, value not echoed), another tenant (404), success, and the empty list.
4. Every write lists the documents the test reads back, and the audit row where one is written.
5. Every EDGE-CASES.md group has findings or "n/a: <reason>", and the pre-mortem exists.
6. Nothing about money, sign-in, roles and permissions, the audit log, deleting data or a live database step is decided by the agent.
7. The contract has no "TBD", "TODO", "?" or "etc.".
8. At least one non-goal and two alternatives are written.
9. Owner decisions are answered or marked blocking; a blocking one stops approval.
10. The spec is small: at most 10 criteria and 7 open questions; otherwise propose a split.

The short form needs only 1, 6 and a "Checks" list of at most 5.
