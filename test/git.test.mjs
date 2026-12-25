import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanupAnalysisWorktree, cleanupClosedWorktrees, cleanupFixWorktree, gitRun, normalizeRuntimeConfig } from '../dist/server.js';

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

test('runtime config enables deleteFixBranchOnMerge by default', () => {
  assert.equal(normalizeRuntimeConfig({}).deleteFixBranchOnMerge, true);
  assert.equal(normalizeRuntimeConfig({ deleteFixBranchOnMerge: false }).deleteFixBranchOnMerge, false);
  assert.equal(normalizeRuntimeConfig({ deleteFixBranchOnMerge: 'false' }).deleteFixBranchOnMerge, false);
});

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

test('cleanupFixWorktree removes a clean worktree and its unchanged branch', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const worktree = `${repo}-fix`;
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-1', worktree, head])).ok, true);

  const result = await cleanupFixWorktree(repo, { worktreeDir: worktree, branch: 'pr-fix-test-1', branchBase: head });
  assert.equal(result.removed, true);
  assert.equal(result.branchRemoved, true);
  assert.equal(result.warning, '');
  assert.equal(fs.existsSync(worktree), false);
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-1'])).ok, false);
});

test('cleanupFixWorktree keeps a dirty worktree and reports the warning', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const worktree = `${repo}-fix`;
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-2', worktree, head])).ok, true);
  fs.writeFileSync(path.join(worktree, 'README.md'), 'local edit\n');

  const result = await cleanupFixWorktree(repo, { worktreeDir: worktree, branch: 'pr-fix-test-2', branchBase: head });
  assert.equal(result.removed, false);
  assert.equal(result.kept, true);
  assert.equal(result.dirty, true);
  assert.match(result.warning, /未提交修改/);
  assert.equal(fs.existsSync(worktree), true);
  assert.equal((await gitRun(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim(), 'pr-fix-test-2');
});

test('cleanupFixWorktree keeps a branch with local commits after removing the worktree', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const worktree = `${repo}-fix`;
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-3', worktree, head])).ok, true);
  fs.writeFileSync(path.join(worktree, 'README.md'), 'committed fix\n');
  execFileSync('git', ['add', 'README.md'], { cwd: worktree, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'local fix'], { cwd: worktree, stdio: 'ignore' });

  const result = await cleanupFixWorktree(repo, { worktreeDir: worktree, branch: 'pr-fix-test-3', branchBase: head });
  assert.equal(result.removed, true);
  assert.equal(result.branchRemoved, false);
  assert.match(result.warning, /分支仍保留/);
  assert.equal(fs.existsSync(worktree), false);
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-3'])).ok, true);
});

test('cleanupAnalysisWorktree only removes a clean detached worktree', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const worktree = `${repo}-analysis`;
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '--detach', worktree, head])).ok, true);
  assert.deepEqual(await cleanupAnalysisWorktree(repo, worktree), { removed: true });
  assert.equal(fs.existsSync(worktree), false);
});

test('cleanupClosedWorktrees removes clean analysis and fix worktrees for a merged PR', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const analysisDir = `${repo}-analysis`;
  const fixDir = `${repo}-fix`;
  t.after(() => fs.rmSync(analysisDir, { recursive: true, force: true }));
  t.after(() => fs.rmSync(fixDir, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '--detach', analysisDir, head])).ok, true);
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-10', fixDir, head])).ok, true);
  const pr = {
    state: 'merged',
    repoPath: repo,
    analysis: { worktreeDir: analysisDir },
    fix: { worktreeDir: fixDir, branch: 'pr-fix-test-10', branchBase: head }
  };

  assert.equal(await cleanupClosedWorktrees(pr), true);
  assert.equal(pr.analysis.worktreeDir, '');
  assert.equal(pr.fix.worktreeDir, '');
  assert.equal(pr.fix.branch, '');
  assert.equal(pr.cleanupWarning, '');
  assert.ok(Date.parse(pr.worktreesCleanedAt) > 0);
  assert.equal(fs.existsSync(analysisDir), false);
  assert.equal(fs.existsSync(fixDir), false);
});

test('cleanupClosedWorktrees keeps a dirty fix worktree and its warning', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const analysisDir = `${repo}-analysis`;
  const fixDir = `${repo}-fix`;
  t.after(() => fs.rmSync(analysisDir, { recursive: true, force: true }));
  t.after(() => fs.rmSync(fixDir, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '--detach', analysisDir, head])).ok, true);
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-11', fixDir, head])).ok, true);
  fs.writeFileSync(path.join(fixDir, 'local-change.txt'), 'keep me\n');
  const pr = {
    state: 'merged',
    repoPath: repo,
    analysis: { worktreeDir: analysisDir },
    fix: { worktreeDir: fixDir, branch: 'pr-fix-test-11', branchBase: head }
  };

  assert.equal(await cleanupClosedWorktrees(pr, { deleteFixBranchOnMerge: true }), true);
  assert.equal(pr.analysis.worktreeDir, '');
  assert.equal(pr.fix.worktreeDir, fixDir);
  assert.equal(pr.fix.branch, 'pr-fix-test-11');
  assert.equal(pr.fix.dirty, true);
  assert.match(pr.cleanupWarning, /未提交修改/);
  assert.equal(fs.existsSync(analysisDir), false);
  assert.equal(fs.readFileSync(path.join(fixDir, 'local-change.txt'), 'utf8'), 'keep me\n');
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-11'])).ok, true);
});

test('cleanupClosedWorktrees ignores open or still-running PRs', async () => {
  const open = { state: 'open', repoPath: 'unused', analysis: { worktreeDir: 'dir' } };
  const running = { state: 'closed', repoPath: 'unused', analysis: { status: 'running', worktreeDir: 'dir' } };
  assert.equal(await cleanupClosedWorktrees(open), false);
  assert.equal(await cleanupClosedWorktrees(running), false);
  assert.equal(open.analysis.worktreeDir, 'dir');
  assert.equal(running.analysis.worktreeDir, 'dir');
});

test('cleanupClosedWorktrees force-deletes a merged fix branch with local commits by default', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const fixDir = `${repo}-fix`;
  t.after(() => fs.rmSync(fixDir, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-12', fixDir, head])).ok, true);
  fs.writeFileSync(path.join(fixDir, 'fix.txt'), 'local commit\n');
  execFileSync('git', ['add', 'fix.txt'], { cwd: fixDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'local fix'], { cwd: fixDir, stdio: 'ignore' });
  const pr = {
    state: 'merged',
    repoPath: repo,
    fix: { worktreeDir: fixDir, branch: 'pr-fix-test-12', branchBase: head }
  };

  assert.equal(await cleanupClosedWorktrees(pr), true);
  assert.equal(pr.fix.worktreeDir, '');
  assert.equal(pr.fix.branch, '');
  assert.equal(pr.cleanupWarning, '');
  assert.equal(fs.existsSync(fixDir), false);
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-12'])).ok, false);
});

test('cleanupClosedWorktrees keeps the merged fix branch when deleteFixBranchOnMerge is false', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const fixDir = `${repo}-fix`;
  t.after(() => fs.rmSync(fixDir, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-13', fixDir, head])).ok, true);
  fs.writeFileSync(path.join(fixDir, 'fix.txt'), 'local commit\n');
  execFileSync('git', ['add', 'fix.txt'], { cwd: fixDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'local fix'], { cwd: fixDir, stdio: 'ignore' });
  const pr = {
    state: 'merged',
    repoPath: repo,
    fix: { worktreeDir: fixDir, branch: 'pr-fix-test-13', branchBase: head }
  };

  assert.equal(await cleanupClosedWorktrees(pr, { deleteFixBranchOnMerge: false }), true);
  assert.equal(pr.fix.worktreeDir, '');
  assert.equal(pr.fix.branch, 'pr-fix-test-13');
  assert.match(pr.cleanupWarning, /分支仍保留/);
  assert.equal(fs.existsSync(fixDir), false);
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-13'])).ok, true);
});

test('cleanupClosedWorktrees keeps a local commit branch for a closed but unmerged PR', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const fixDir = `${repo}-fix`;
  t.after(() => fs.rmSync(fixDir, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-14', fixDir, head])).ok, true);
  fs.writeFileSync(path.join(fixDir, 'fix.txt'), 'local commit\n');
  execFileSync('git', ['add', 'fix.txt'], { cwd: fixDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'local fix'], { cwd: fixDir, stdio: 'ignore' });
  const pr = {
    state: 'closed',
    repoPath: repo,
    fix: { worktreeDir: fixDir, branch: 'pr-fix-test-14', branchBase: head }
  };

  assert.equal(await cleanupClosedWorktrees(pr, { deleteFixBranchOnMerge: true }), true);
  assert.equal(pr.fix.worktreeDir, '');
  assert.equal(pr.fix.branch, 'pr-fix-test-14');
  assert.match(pr.cleanupWarning, /分支仍保留/);
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-14'])).ok, true);
});

test('cleanupClosedWorktrees deletes a retained merged fix branch when its worktree is already gone', async t => {
  const repo = makeRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const fixDir = `${repo}-fix`;
  t.after(() => fs.rmSync(fixDir, { recursive: true, force: true }));
  const head = (await gitRun(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await gitRun(repo, ['worktree', 'add', '-b', 'pr-fix-test-15', fixDir, head])).ok, true);
  fs.writeFileSync(path.join(fixDir, 'fix.txt'), 'local commit\n');
  execFileSync('git', ['add', 'fix.txt'], { cwd: fixDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'local fix'], { cwd: fixDir, stdio: 'ignore' });
  assert.equal((await gitRun(repo, ['worktree', 'remove', '--force', fixDir])).ok, true);
  const pr = {
    state: 'merged',
    repoPath: repo,
    worktreesCleanedAt: '2026-01-01T00:00:00.000Z',
    fix: { worktreeDir: '', branch: 'pr-fix-test-15', branchBase: head }
  };

  assert.equal(await cleanupClosedWorktrees(pr, { deleteFixBranchOnMerge: true }), true);
  assert.equal(pr.fix.branch, '');
  assert.equal(pr.cleanupWarning, '');
  assert.equal((await gitRun(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/pr-fix-test-15'])).ok, false);
});
