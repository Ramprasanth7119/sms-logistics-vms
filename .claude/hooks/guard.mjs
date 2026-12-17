#!/usr/bin/env node
// PreToolUse guard. Light on purpose: it refuses only four things and otherwise stays silent, so
// the normal permission rules apply.
//   1. A push to main (or master), unless the lead's own settings set VMS_LEAD=1.
//   2. Any force push, for everyone.
//   3. Reading or printing a .env file (.env.example is fine).
//   4. The developer's own moves in .claude/dojo/forbidden.json.
// It also reminds Claude (never blocks) when a commit or push has no spec, or a push has code the
// checkpoint has not seen. Strict mode, which would block on those, is not built: ask the owner.
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { moveIn, readUserMoves } from './forbidden-moves.mjs';
import { checkpointCovers, currentBranch, isMain, readSpecState } from './spec-gate.mjs';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
// Set only in the lead's own git-ignored .claude/settings.local.json ("env": { "VMS_LEAD": "1" }),
// so the person who merges pull requests can push main. Force pushes stay refused.
const LEAD = process.env.VMS_LEAD === '1';

function out(hookSpecificOutput) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...hookSpecificOutput } }));
  process.exit(0);
}
const deny = (reason) => out({ permissionDecision: 'deny', permissionDecisionReason: reason });

// ---------------------------------------------------------------- .env

// A .env name in a command: after a separator, quote, `=`, `:` or redirect, and before the end of
// the word, a separator, or a glob or variable that may extend it (`.env*`, `.env$X`).
const ENV_END = String.raw`(\.(?!example\b)[\w.-]+)?(?=$|[\s'"/;|&)<>*?[{$\x60])`;
const ENV_IN_COMMAND = new RegExp(String.raw`(^|[\s/'"=:<>])\.env${ENV_END}`);
// After a value only the shell knows: `${DIR}.env`, `$DIR.env`, `$(…).env`.
const ENV_AFTER_VALUE = new RegExp(String.raw`(\$\{?\w+\}?|[)\x60])\.env${ENV_END}`);
const ENV_PATH = /(^|\/)\.env(\.(?!example$)[\w.-]+)?$/;
const ENV_REASON =
  'Never read or print .env files: they hold live secrets. Ask the developer to look at the value themselves, or use .env.example for the variable names.';

function isEnvPath(path, cwd) {
  if (typeof path !== 'string' || path === '') return false;
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  const candidates = [absolute];
  try {
    candidates.push(realpathSync(absolute));
  } catch {
    // Not there yet: the path as written is what counts.
  }
  return candidates.some((p) => ENV_PATH.test(p.split('\\').join('/')));
}

// Text inside a heredoc is data (a commit message, a file body), not a command.
function withoutHeredocBodies(command) {
  return command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, (m) => m.split('\n')[0]);
}

// ---------------------------------------------------------------- git push

const WORD = String.raw`(?:"[^"]*"|'[^']*'|[^\s;&|'"]+)`;
// `git` with the global options that may come before the subcommand (-C takes a folder).
const GIT_PUSH = new RegExp(String.raw`\bgit((?:\s+(?:-C|-c|--git-dir|--work-tree)\s+${WORD}|\s+-\S+)*)\s+push\b`);
const unquote = (word) => word.replace(/^(['"])(.*)\1$/, '$2');

/** The branch a push destination names: `refs/heads/main`, `heads/main` and `main` are all main. */
function branchOf(ref) {
  return ref.replace(/\/{2,}/g, '/').replace(/\/$/, '').replace(/^refs\//, '').replace(/^heads\//, '');
}

/** Each simple command of a line, with the folder it runs in when a literal `cd` came before it. */
function segments(command, cwd) {
  const result = [];
  let dir = cwd;
  for (const part of command.split(/&&|\|\||;|\n|\|/)) {
    const cd = /^\s*cd\s+(\S+)\s*$/.exec(part);
    if (cd) {
      const target = resolve(dir, unquote(cd[1]).replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
      if (existsSync(target)) dir = target;
      continue;
    }
    result.push({ text: part, dir });
  }
  return result;
}

/** Why a `git push` is refused, or null. */
function pushRefusal(text, dir) {
  const match = GIT_PUSH.exec(text);
  if (!match) return null;
  const pre = match[1].match(new RegExp(WORD, 'g')) ?? [];
  const c = pre.indexOf('-C');
  const repoDir = c >= 0 && pre[c + 1] ? resolve(dir, unquote(pre[c + 1])) : dir;
  const words = (text.slice(match.index + match[0].length).match(new RegExp(WORD, 'g')) ?? []).map(unquote);

  const positional = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (/^(?:-f|--force|--force-with-lease(?:=.*)?|--force-if-includes|--mirror)$/.test(word) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(word)) {
      return 'Force pushes are refused for everyone: they rewrite history other people have. Push a new commit instead.';
    }
    if (/^--(?:all|branches)$/.test(word)) return 'Pushing every branch (--all) may push main. Push your branch by name.';
    if (/^(?:-o|--push-option|--receive-pack|--exec|--repo)$/.test(word)) {
      i += 1;
      continue;
    }
    if (!word.startsWith('-')) positional.push(word);
  }
  const refspecs = positional.slice(1);
  if (refspecs.some((r) => r.startsWith('+'))) {
    return 'A `+branch` refspec is a force push, refused for everyone. Push a new commit instead.';
  }
  if (refspecs.some((r) => /[$`*?]/.test(r))) return 'Name the branch you push literally, so the guard can tell it is not main.';

  const current = currentBranch(repoDir);
  const destinations = refspecs.length === 0 ? [current] : refspecs.map((r) => {
    const colon = r.indexOf(':');
    const dest = colon === -1 ? r : r.slice(colon + 1);
    return dest === 'HEAD' || dest === '' ? (colon === -1 ? current : dest) : dest;
  });
  if (!LEAD && destinations.some((d) => d && isMain(branchOf(d)))) {
    return 'Never push to main. Push your feature branch and open a pull request; the lead merges it.';
  }
  return null;
}

// ---------------------------------------------------------------- reminders

function reminders(command, dir) {
  const notes = [];
  const committing = /\bgit\b[^\n;&|]*\bcommit\b/.test(command);
  const pushing = GIT_PUSH.test(command);
  if (!committing && !pushing) return notes;
  const branch = currentBranch(dir);
  if (!branch || isMain(branch)) return notes;
  const spec = readSpecState(dir, branch);
  if (!spec.exists) {
    notes.push(`Reminder (not blocking): branch ${branch} has no spec at ${spec.path}. Run the feature-intake skill (the short form is fine for a small screen-only change) before more code.`);
  } else if (pushing && !checkpointCovers(dir, spec.checkpoint)) {
    notes.push(`Reminder (not blocking): the checkpoint in ${spec.path} does not cover HEAD. Run the checkpoint skill, fix its must-fix items, then push.`);
  }
  return notes;
}

// ---------------------------------------------------------------- main

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input;
try {
  input = JSON.parse(raw);
} catch {
  process.exit(0);
}
const tool = String(input.tool_name ?? '');
const args = input.tool_input ?? {};
const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : PROJECT_DIR;

if (/^(?:Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
  if (isEnvPath(args.file_path ?? args.notebook_path, cwd)) deny(ENV_REASON);
  process.exit(0);
}
if (tool === 'Grep' || tool === 'Glob') {
  const named = [args.path, args.glob, tool === 'Glob' ? args.pattern : null].filter((v) => typeof v === 'string');
  if (named.some((v) => isEnvPath(v, cwd) || ENV_IN_COMMAND.test(` ${v}`))) deny(ENV_REASON);
  process.exit(0);
}
if (tool !== 'Bash') process.exit(0);

const command = String(args.command ?? '');
const { moves } = readUserMoves(PROJECT_DIR);
const move = moveIn(command, moves);
if (move) deny(`Forbidden move "${move.name}": ${move.message}`);

const judged = withoutHeredocBodies(command);
if (ENV_IN_COMMAND.test(judged) || ENV_AFTER_VALUE.test(judged)) deny(ENV_REASON);

let dir = cwd;
for (const segment of segments(judged, cwd)) {
  const reason = pushRefusal(segment.text, segment.dir);
  if (reason) deny(reason);
  if (GIT_PUSH.test(segment.text) || /\bgit\b.*\bcommit\b/.test(segment.text)) dir = segment.dir;
}

const notes = reminders(judged, dir);
if (notes.length) out({ additionalContext: notes.join('\n') });
process.exit(0);
