// Branch and spec state, shared by guard.mjs (PreToolUse) and intake-reminder.mjs (UserPromptSubmit).
// It only reads git and the spec file, so checking it costs no model tokens. Nothing here blocks:
// the guard turns these facts into reminders (strict mode, which would block, is not built yet).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function git(dir, ...args) {
  try {
    return execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch {
    return null;
  }
}

/** The checked-out branch, or null when detached or not a repository. */
export function currentBranch(dir) {
  return git(dir, 'branch', '--show-current') || null;
}

export const isMain = (branch) => branch === 'main' || branch === 'master';

/** `feat/x-y` keeps its spec in `docs/specs/feat-x-y.md`. */
export function specPathFor(branch) {
  return join('docs', 'specs', `${branch.replace(/\//g, '-')}.md`);
}

/**
 * The spec of a branch: whether it exists and the commit its last checkpoint passed, from a line
 * `Checkpoint: PASS <sha> ...` under `## Checkpoints`.
 */
export function readSpecState(dir, branch) {
  const path = specPathFor(branch);
  let text;
  try {
    text = readFileSync(join(dir, path), 'utf8');
  } catch {
    return { path, exists: false, checkpoint: null };
  }
  const passes = [...text.matchAll(/^Checkpoint:[ \t]*PASS[ \t]+([0-9a-f]{7,40})\b/gm)];
  return { path, exists: true, checkpoint: passes.at(-1)?.[1] ?? null };
}

/**
 * True when the checkpoint commit covers HEAD: it is HEAD, or only spec files changed after it
 * (recording the checkpoint is itself a commit).
 */
export function checkpointCovers(dir, sha) {
  if (!sha) return false;
  const head = git(dir, 'rev-parse', 'HEAD');
  const reviewed = git(dir, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`);
  if (!head || !reviewed) return false;
  if (head === reviewed) return true;
  if (git(dir, 'merge-base', '--is-ancestor', reviewed, head) === null) return false;
  const changed = git(dir, 'diff', '--name-only', `${reviewed}..${head}`);
  return changed !== null && changed.split('\n').every((file) => !file || file.startsWith('docs/specs/'));
}
