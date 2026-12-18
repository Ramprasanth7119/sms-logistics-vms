// Run with `npm run test:hooks` (node --test). Each case feeds the guard a tool call the way Claude
// Code does and checks its answer, in a throwaway git repository so branches and specs are real.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

// fileURLToPath, not URL.pathname: on Windows the pathname is "/E:/...", which node resolves to "E:\E:\...".
const GUARD = fileURLToPath(new URL('./guard.mjs', import.meta.url));
let repo;
const sh = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'guard-test-'));
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 'test@example.invalid');
  sh('config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a.txt'), 'a');
  sh('add', 'a.txt');
  sh('commit', '-q', '-m', 'first');
});
after(() => rmSync(repo, { recursive: true, force: true }));

function run(tool, toolInput, env = {}) {
  const result = spawnSync('node', [GUARD], {
    input: JSON.stringify({ tool_name: tool, tool_input: toolInput, cwd: repo, session_id: 't' }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo, VMS_LEAD: '', ...env },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
}
const bash = (command, env) => run('Bash', { command }, env);
const denied = (answer) => answer?.permissionDecision === 'deny';

describe('push to main', () => {
  for (const command of ['git push origin main', 'git push origin HEAD:main', 'git push origin feat/x:refs/heads/main', 'git push -u origin master', 'cd . && git push origin main']) {
    test(`refuses: ${command}`, () => assert.ok(denied(bash(command))));
  }
  test('refuses a bare push while on main', () => assert.ok(denied(bash('git push'))));
  test('allows a feature branch', () => {
    sh('switch', '-q', '-c', 'feat/x');
    assert.ok(!denied(bash('git push -u origin feat/x')));
    assert.ok(!denied(bash('git push')));
    sh('switch', '-q', 'main');
  });
  test('the lead may push main', () => assert.equal(bash('git push origin main', { VMS_LEAD: '1' }), null));
});

describe('force push', () => {
  for (const command of ['git push -f origin feat/x', 'git push --force origin feat/x', 'git push --force-with-lease origin feat/x', 'git push origin +feat/x', 'git push -uf origin feat/x', 'git push --mirror origin']) {
    test(`refuses: ${command}`, () => assert.ok(denied(bash(command))));
  }
  test('refuses it for the lead too', () => assert.ok(denied(bash('git push --force origin main', { VMS_LEAD: '1' }))));
});

describe('.env files', () => {
  for (const command of ['cat .env', 'cat apps/web/.env.local', 'less ./.env.vercel', 'grep KEY .env.production', 'source .env', 'head -3 "$HOME/x/.env"']) {
    test(`refuses: ${command}`, () => assert.ok(denied(bash(command))));
  }
  test('allows .env.example', () => assert.equal(bash('cat apps/web/.env.example'), null));
  test('allows a commit message that mentions .env', () => assert.ok(!denied(bash("git commit -F - <<'EOF'\nKeep .env out of git\nEOF"))));
  test('Read refuses .env and allows .env.example', () => {
    assert.ok(denied(run('Read', { file_path: join(repo, 'apps/web/.env.local') })));
    assert.equal(run('Read', { file_path: join(repo, '.env.example') }), null);
  });
  test('Grep refuses a .env path', () => assert.ok(denied(run('Grep', { pattern: 'KEY', path: '.env' }))));
});

describe('forbidden moves', () => {
  test('refuses a listed fragment and allows others', () => {
    mkdirSync(join(repo, '.claude/dojo'), { recursive: true });
    writeFileSync(join(repo, '.claude/dojo/forbidden.json'), JSON.stringify({ moves: [{ name: 'No reset', fragment: 'git reset --hard', message: 'Ask first.' }] }));
    assert.ok(denied(bash('git   reset   --hard HEAD~1')));
    assert.equal(bash('git status'), null);
    rmSync(join(repo, '.claude'), { recursive: true });
  });
});

describe('reminders, never blocks', () => {
  test('a commit without a spec gets a reminder', () => {
    sh('switch', '-q', '-c', 'feat/y');
    const answer = bash('git commit -m x');
    assert.ok(!denied(answer));
    assert.match(answer.additionalContext, /no spec/);
  });
  test('a push past the checkpoint gets a reminder; a covered one is silent', () => {
    mkdirSync(join(repo, 'docs/specs'), { recursive: true });
    writeFileSync(join(repo, 'docs/specs/feat-y.md'), '# y\n');
    sh('add', 'docs');
    sh('commit', '-q', '-m', 'spec');
    assert.match(bash('git push -u origin feat/y').additionalContext, /checkpoint/);
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'docs/specs/feat-y.md'), `# y\n\n## Checkpoints\nCheckpoint: PASS ${head} 2026-12-16 frontend\n`);
    sh('commit', '-q', '-am', 'checkpoint');
    assert.equal(bash('git push -u origin feat/y'), null);
  });
});
