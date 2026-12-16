# Working rules (always apply)

- One feature, one branch (`feat/<name>` or `fix/<name>`), one pull request. Code is not changed on `main`.
- Stage files by name. Never `git add -A` or `git add .`.
- Never force-push or rewrite pushed history. Never push `main`: the lead (Karthick, senior developer) re-tests each pull request with the `lead-review` skill and merges it into `main`, and only the lead's session has `VMS_LEAD=1`. Ramprasanth (developer) works on branches and opens pull requests.
- A guard refusal is an answer, not an obstacle: do what its reason says, never retry the same thing another way.
- Reviewers run only at the checkpoint (before "done" and before a push), never on ordinary prompts: they are the expensive part.
- Subagents get a brief with the spec path, the exact files and the range; they never commit or push.
- `main` deploys to production on Vercel when it changes. Anything that needs a live database step or a Vercel setting is listed in the pull request for the owner, not run by Claude.
