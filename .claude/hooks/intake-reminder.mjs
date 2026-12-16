#!/usr/bin/env node
// UserPromptSubmit hook. When a prompt asks for code work and the branch is not ready for it, it
// adds one short reminder so Claude starts with the right step. Each reminder is said once per
// session and branch state (to keep token use low), and it never blocks a prompt.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { currentBranch, git, isMain, readSpecState } from './spec-gate.mjs';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

// Broad on purpose: a reminder too many costs a sentence, a missed one costs a feature built blind.
const CODE_WORK =
  /\b(build|add|create|make|implement|change|update|modify|fix|wire|refactor|rename|remove|delete|migrate|endpoint|api|screen|page|component|form|feature|report|job|bug|broken|crash|error)\w*/i;

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input;
try {
  input = JSON.parse(raw);
} catch {
  process.exit(0);
}
if (!CODE_WORK.test(String(input.prompt ?? ''))) process.exit(0);

const DIR = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : PROJECT_DIR;
const branch = currentBranch(DIR);
if (!branch) process.exit(0);

function remind(state, text) {
  const gitDir = git(DIR, 'rev-parse', '--absolute-git-dir');
  if (gitDir && input.session_id) {
    const dir = join(gitDir, 'claude-reminders');
    const key = createHash('sha256').update(`${String(input.session_id)}\0${branch}\0${state}`).digest('hex').slice(0, 32);
    if (existsSync(join(dir, key))) process.exit(0);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, key), '');
    } catch {
      // If the marker cannot be written the reminder is simply repeated next time.
    }
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }));
  process.exit(0);
}

if (isMain(branch)) {
  remind('main', `Repo rule: code changes are made on a branch, not ${branch}. If this prompt asks for code work, first run \`git switch -c feat/<short-name>\` (or fix/<name>), then the feature-intake skill.`);
}
const spec = readSpecState(DIR, branch);
if (!spec.exists) {
  remind('intake', `Repo rule: branch ${branch} has no spec (${spec.path}). If this prompt asks for code work, run the feature-intake skill first; a small screen-only change uses its short form. Run the checkpoint skill before saying the work is done and before pushing.`);
}
process.exit(0);
