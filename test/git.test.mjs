import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitRun } from '../dist/server.js';

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-git-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'README.md'), 'test\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'init');
  return dir;
}

test('gitRun treats non-zero exits without stderr as failures', async t => {
  const dir = makeRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal((await gitRun(dir, ['show-ref', '--verify', '--quiet', 'refs/heads/main'])).ok, true);
  const missing = await gitRun(dir, ['show-ref', '--verify', '--quiet', 'refs/heads/missing']);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /exited with code/);
  const worktree = `${dir}-worktree`;
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  const head = (await gitRun(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  const added = await gitRun(dir, ['worktree', 'add', '-b', 'pr-fix-test-265', worktree, head]);
  assert.equal(added.ok, true, added.error);
  assert.equal((await gitRun(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim(), 'pr-fix-test-265');
});
