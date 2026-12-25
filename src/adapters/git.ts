import fsp from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { filterWorktreeStatus, fixBranchName, worktreeDirName } from '../core.js';
import { normalizeFix } from '../config.js';
import type { Pr } from '../types.js';
import { clipError, messageOf } from '../shared/util.js';
import { cleanError, runProcess } from './process.js';
import { fsPathKey, isPathWithin, pathExists, repoUrlMatches, sameFsPath } from './paths.js';

// All git commands go through simple-git; gitRun keeps its non-throwing result shape for the callers below.
export async function gitRun(dir: string, args: string[], timeoutMs = 15000): Promise<{ ok: boolean; stdout: string; error: string }> {
  try {
    const stdout = await simpleGit({
      baseDir: dir,
      timeout: { block: timeoutMs },
      // simple-git ignores non-zero exits without stderr by default; quiet probes (e.g. show-ref --quiet) rely on exit codes.
      errors: (error, result) => {
        if (error || !result.exitCode) return error;
        const output = Buffer.concat([...result.stdErr, ...result.stdOut]).toString().trim();
        return new Error(output || `git exited with code ${result.exitCode}`);
      }
    }).raw(args);
    return { ok: true, stdout: String(stdout ?? ''), error: '' };
  } catch (error) {
    return { ok: false, stdout: '', error: messageOf(error) };
  }
}
export const gitValue = async (dir: string, args: string[]): Promise<string> => {
  const result = await gitRun(dir, args);
  return result.ok ? result.stdout.trim() : '';
};
export async function listGitWorktrees(repoPath: string): Promise<Array<{ path: string; head: string; branch: string; detached: boolean }>> {
  const result = await gitRun(repoPath, ['worktree', 'list', '--porcelain']);
  if (!result.ok) return [];
  const list: Array<{ path: string; head: string; branch: string; detached: boolean }> = [];
  for (const block of result.stdout.trim().split(/\r?\n\s*\r?\n/)) {
    const fields = new Map(block.split(/\r?\n/).map(line => [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)])),
      worktree = fields.get('worktree') || '';
    if (worktree) list.push({ path: worktree, head: fields.get('HEAD') || '', branch: (fields.get('branch') || '').replace(/^refs\/heads\//, ''), detached: fields.has('detached') });
  }
  return list;
}
export async function getWorktreeChanges(dir: string): Promise<string[]> {
  const result = await gitRun(dir, ['status', '--porcelain', '--untracked-files=all'], 30000);
  if (!result.ok) return [`(git status 失败：${clipError(result.error) || '未知错误'})`];
  return filterWorktreeStatus(result.stdout);
}
export async function readGitRemotes(repoPath: string): Promise<Array<{ name: string; url: string }>> {
  try {
    const remotes = await simpleGit({ baseDir: repoPath, timeout: { block: 15000 } }).getRemotes(true);
    return remotes.map(remote => ({ name: remote.name, url: remote.refs.fetch || remote.refs.push || '' })).filter(remote => Boolean(remote.url));
  } catch {
    return [];
  }
}
export async function findMatchingRemote(repoPath: string, pr: Pr): Promise<string> {
  const [owner = '', repoName = ''] = String(pr?.headRepo || pr?.repo || '').split('/');
  if (!owner || !repoName) return '';
  return (await readGitRemotes(repoPath)).find(remote => repoUrlMatches(remote.url, owner, repoName))?.name || '';
}

export async function resolvePrCommit(repoPath: string, pr: Pr): Promise<{ commit: string; usedLatest: boolean }> {
  const inside = await gitRun(repoPath, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') throw new Error(`本地路径不是 Git 仓库：${repoPath}`);
  const branch = String(pr?.branch || '').trim(),
    headSha = String(pr?.headSha || '').trim();
  const hasCommit = async (sha: string): Promise<boolean> => Boolean(sha) && (await gitRun(repoPath, ['cat-file', '-e', `${sha}^{commit}`])).ok;
  let commit = (await hasCommit(headSha)) ? headSha : '';
  if (!commit) {
    if (!branch && !headSha) throw new Error('该 PR 缺少源分支信息，无法检出分析工作区');
    const remotes = await readGitRemotes(repoPath);
    const [headOwner = '', headRepoName = ''] = String(pr?.headRepo || pr?.repo || '').split('/');
    const matched = remotes.find(remote => repoUrlMatches(remote.url, headOwner, headRepoName));
    const targets = new Set((matched ? [matched.name] : []).concat(remotes.map(remote => remote.name)));
    const headUrl = String(pr?.headRepoUrl || '').trim();
    if (headUrl) targets.add(headUrl);
    if (branch)
      for (const target of targets) {
        const fetched = await gitRun(repoPath, ['fetch', '--no-tags', target, branch], 120000);
        const resolved = fetched.ok ? await gitRun(repoPath, ['rev-parse', 'FETCH_HEAD^{commit}']) : null;
        if (fetched.ok && (await hasCommit(headSha))) {
          commit = headSha;
          break;
        }
        const value = resolved?.ok ? resolved.stdout.trim() : '';
        if (value) {
          commit = value;
          break;
        }
      }
    if (!commit && headSha)
      for (const target of targets)
        if ((await gitRun(repoPath, ['fetch', '--no-tags', target, headSha], 120000)).ok && (await hasCommit(headSha))) {
          commit = headSha;
          break;
        }
  }
  if (!commit) throw new Error(`无法获取 PR 源分支（${branch || headSha || '未知'}）的提交，请确认本地仓库可拉取该分支`);
  return { commit, usedLatest: !headSha ? Boolean(branch && commit) : commit !== headSha };
}
export function worktreeTarget(pr: Pr, repoPath: string, workspaceDir: string, kind: 'analysis' | 'fix') {
  const repoName = String(pr?.repoName || String(pr?.repo || '').split('/')[1] || path.basename(String(repoPath || '')) || 'repo');
  const root = path.join(path.resolve(String(workspaceDir)), '.worktrees');
  return { repoName, root, dir: path.join(root, worktreeDirName({ repoName, number: pr.number, kind })) };
}
export async function prepareAnalysisWorktree(pr: Pr, repoPath: string, workspaceDir: string): Promise<{ dir: string; commit: string; usedLatest: boolean }> {
  const { root, dir } = worktreeTarget(pr, repoPath, workspaceDir, 'analysis');
  await fsp.mkdir(root, { recursive: true });
  const resolved = await resolvePrCommit(repoPath, pr);
  const existing = (await listGitWorktrees(repoPath)).find(item => sameFsPath(item.path, dir));
  if (existing) {
    if ((await getWorktreeChanges(dir)).length > 0) throw new Error(`分析工作区存在未提交修改，无法覆盖：${dir}`);
    const removed = await gitRun(repoPath, ['worktree', 'remove', '--force', dir], 60000);
    if (!removed.ok) throw new Error(`无法清理旧分析工作区：${clipError(removed.error)}`);
  } else if (await pathExists(dir)) throw new Error(`分析工作区路径已被占用：${dir}`);
  const added = await gitRun(repoPath, ['worktree', 'add', '--detach', dir, resolved.commit], 180000);
  if (!added.ok) throw new Error(`无法检出 PR 源分支（${pr?.branch || resolved.commit.slice(0, 12)}）：${clipError(added.error)}`);
  return { dir, commit: resolved.commit, usedLatest: resolved.usedLatest };
}
export async function prepareFixWorktree(pr: Pr, repoPath: string, workspaceDir: string): Promise<any> {
  const { repoName, root, dir } = worktreeTarget(pr, repoPath, workspaceDir, 'fix');
  const branchName = fixBranchName({ repoName, number: pr.number });
  await fsp.mkdir(root, { recursive: true });
  const remotes = await findMatchingRemote(repoPath, pr);
  const worktrees = await listGitWorktrees(repoPath);
  const existing = worktrees.find(item => sameFsPath(item.path, dir));
  if (existing) {
    const head = await gitValue(dir, ['rev-parse', 'HEAD']),
      actualBranch = await gitValue(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return {
      dir,
      branch: actualBranch && actualBranch !== 'HEAD' ? actualBranch : branchName,
      created: false,
      reused: true,
      newBranch: false,
      stale: Boolean(pr.headSha && head && head !== String(pr.headSha)),
      dirty: (await getWorktreeChanges(dir)).length > 0,
      commit: head,
      usedLatest: Boolean(!pr.headSha),
      remote: remotes
    };
  }
  if (await pathExists(dir)) throw new Error(`修复工作区路径已被占用但不是当前仓库的 worktree：${dir}`);
  const resolved = await resolvePrCommit(repoPath, pr);
  const branchOwner = worktrees.find(item => item.branch === branchName);
  if (branchOwner) throw new Error(`本地修复分支 ${branchName} 已被其他工作区使用：${branchOwner.path}`);
  const branchExists = (await gitRun(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`])).ok;
  const added = branchExists ? await gitRun(repoPath, ['worktree', 'add', dir, branchName], 180000) : await gitRun(repoPath, ['worktree', 'add', '-b', branchName, dir, resolved.commit], 180000);
  if (!added.ok) throw new Error(`无法创建修复工作区（${pr.branch || resolved.commit.slice(0, 12)}）：${clipError(added.error)}`);
  const head = await gitValue(dir, ['rev-parse', 'HEAD']);
  if (remotes && pr.branch) {
    const fetched = await gitRun(repoPath, ['fetch', '--no-tags', remotes, `${pr.branch}:refs/remotes/${remotes}/${pr.branch}`], 120000);
    if (fetched.ok) await gitRun(dir, ['branch', '--set-upstream-to', `${remotes}/${pr.branch}`]);
  }
  return {
    dir,
    branch: branchName,
    created: true,
    reused: false,
    newBranch: !branchExists,
    stale: Boolean(pr.headSha && head && head !== String(pr.headSha)),
    dirty: (await getWorktreeChanges(dir)).length > 0,
    commit: head,
    usedLatest: resolved.usedLatest,
    remote: remotes
  };
}
export async function cleanupAnalysisWorktree(repoPath: string, dir: string, options: { force?: boolean } = {}): Promise<{ removed: boolean }> {
  if (!dir) return { removed: false };
  const existing = (await listGitWorktrees(repoPath)).find(item => sameFsPath(item.path, dir));
  if (!existing) return { removed: false };
  if (!options.force && (await getWorktreeChanges(dir)).length > 0) throw new Error(`分析工作区存在未提交修改，已保留：${dir}`);
  const removed = await gitRun(repoPath, ['worktree', 'remove', '--force', dir], 60000);
  if (!removed.ok) throw new Error(clipError(removed.error) || `无法移除分析工作区：${dir}`);
  return { removed: true };
}
export type FixBranchCleanup = 'safe' | 'keep' | 'force';

export async function cleanupFixBranch(repoPath: string, fix: Pr, mode: FixBranchCleanup): Promise<{ branchRemoved: boolean; warning: string }> {
  const branchName = String(fix?.branch || '');
  if (!branchName) return { branchRemoved: false, warning: '' };
  const exists = await gitRun(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`]);
  if (!exists.ok) return { branchRemoved: true, warning: '' };
  const branchBase = String(fix?.branchBase || '');
  if (mode === 'keep') {
    let warning = '';
    if (branchBase) {
      const unique = await gitRun(repoPath, ['rev-list', '--count', `${branchBase}..${branchName}`]);
      if (unique.ok && Number(unique.stdout.trim()) > 0) warning = `本地修复分支仍保留：${branchName}`;
    }
    return { branchRemoved: false, warning };
  }
  if (mode === 'safe') {
    const unique = branchBase ? await gitRun(repoPath, ['rev-list', '--count', `${branchBase}..${branchName}`]) : null;
    if (!unique?.ok || Number(unique.stdout.trim()) !== 0) return { branchRemoved: false, warning: `本地修复分支仍保留：${branchName}` };
  }
  const deleted = await gitRun(repoPath, ['branch', '-D', branchName]);
  return deleted.ok
    ? { branchRemoved: true, warning: '' }
    : { branchRemoved: false, warning: clipError(deleted.error) || `无法删除本地修复分支：${branchName}` };
}

export async function cleanupFixWorktree(
  repoPath: string,
  fix: Pr,
  branchMode: FixBranchCleanup = 'safe',
  options: { force?: boolean } = {}
): Promise<{ removed: boolean; kept: boolean; branchRemoved: boolean; warning: string; dirty: boolean }> {
  const dir = String(fix?.worktreeDir || ''),
    result = { removed: false, kept: false, branchRemoved: false, warning: '', dirty: false };
  if (!dir) return { ...result, ...(await cleanupFixBranch(repoPath, fix, branchMode)) };
  const existing = (await listGitWorktrees(repoPath)).find(item => sameFsPath(item.path, dir));
  if (!existing) {
    if (await pathExists(dir)) {
      result.kept = true;
      result.warning = `修复工作区目录存在但不是当前仓库的 worktree，已保留：${dir}`;
      return result;
    }
    return { ...result, ...(await cleanupFixBranch(repoPath, fix, branchMode)) };
  }
  if (!options.force && (await getWorktreeChanges(dir)).length > 0) {
    result.kept = true;
    result.dirty = true;
    result.warning = `修复工作区有未提交修改，已保留：${dir}`;
    return result;
  }
  const branchName = existing.branch || String(fix.branch || '');
  const removed = await gitRun(repoPath, ['worktree', 'remove', '--force', dir], 60000);
  if (!removed.ok) {
    result.kept = true;
    result.warning = clipError(removed.error) || `无法移除修复工作区：${dir}`;
    return result;
  }
  result.removed = true;
  return { ...result, ...(await cleanupFixBranch(repoPath, { ...fix, branch: branchName }, branchMode)) };
}
export async function installWorktreeDependencies(dir: string): Promise<{ skipped: boolean; reason?: string; command: string }> {
  const choices: Array<[string, string, string[]]> = [
    ['pnpm-lock.yaml', 'pnpm', ['install', '--frozen-lockfile']],
    ['package-lock.json', 'npm', ['ci']],
    ['yarn.lock', 'yarn', ['install', '--frozen-lockfile']]
  ];
  let command: { name: string; args: string[] } | null = null;
  for (const [file, name, args] of choices)
    if (await pathExists(path.join(dir, file))) {
      command = { name, args };
      break;
    }
  if (!command) return { skipped: true, reason: '未找到 lockfile，跳过依赖安装', command: '' };
  const result = await runProcess(command.name, command.args, { cwd: dir, timeoutMs: 15 * 60 * 1000, shell: true });
  if (result.status !== 0) throw new Error(`依赖安装失败（${command.name} ${command.args.join(' ')}）：${cleanError(result)}`);
  return { skipped: false, command: `${command.name} ${command.args.join(' ')}` };
}

/** Remove safe worktrees after a PR is closed; merged PRs may force-delete the local fix branch. */
export async function cleanupClosedWorktrees(pr: Pr, options: { deleteFixBranchOnMerge?: boolean } = {}): Promise<boolean> {
  if (!pr || (pr.state !== 'merged' && pr.state !== 'closed') || !pr.repoPath || pr.analysis?.status === 'running') return false;
  const warnings: string[] = [];
  const analysis = pr.analysis;
  if (analysis?.worktreeDir) {
    try {
      const result = await cleanupAnalysisWorktree(pr.repoPath, analysis.worktreeDir);
      if (result.removed || !(await pathExists(analysis.worktreeDir))) analysis.worktreeDir = '';
    } catch (error) {
      warnings.push(`分析工作区未清理：${messageOf(error)}`);
    }
  }
  const fix = normalizeFix(pr.fix);
  if (fix.worktreeDir || fix.branch) {
    const branchMode: FixBranchCleanup = pr.state === 'merged' ? (options.deleteFixBranchOnMerge === false ? 'keep' : 'force') : 'safe';
    const result = await cleanupFixWorktree(pr.repoPath, fix, branchMode);
    if (result.removed) {
      fix.worktreeDir = '';
      fix.dirty = false;
      fix.stale = false;
    }
    if (result.branchRemoved) {
      fix.branch = '';
      fix.branchBase = '';
      fix.baseCommit = '';
    }
    if (result.kept) {
      fix.dirty = result.dirty;
      if (!result.warning) warnings.push(`修复工作区已保留：${fix.worktreeDir}`);
    } else if (fix.worktreeDir && !(await pathExists(fix.worktreeDir))) fix.worktreeDir = '';
    if (result.warning) warnings.push(result.warning);
    pr.fix = fix;
  }
  pr.cleanupWarning = warnings.join('；');
  pr.worktreesCleanedAt = new Date().toISOString();
  return true;
}

export function clearCleanupWarningIfEmpty(pr: Pr): void {
  if (!pr.analysis?.worktreeDir && !pr.fix?.worktreeDir && !pr.fix?.branch) pr.cleanupWarning = '';
}

export type LocalDeleteResult = {
  ok: boolean;
  removedWorktree: boolean;
  removedBranch: boolean;
  changedFiles: number;
  extraCommits: number;
  branch: string;
  requiresConfirmation?: boolean;
  error?: string;
};

/** Delete only local plugin-managed resources. This never pushes or touches remote branches. */
export async function deleteLocalResources(
  pr: Pr,
  kind: 'analysis' | 'fix',
  options: { force?: boolean } = {}
): Promise<LocalDeleteResult> {
  const base = { removedWorktree: false, removedBranch: false, changedFiles: 0, extraCommits: 0, branch: '' },
    repoPath = String(pr?.repoPath || '');
  if (!repoPath) return { ...base, ok: false, error: '该 PR 没有本地仓库目录' };
  const worktrees = await listGitWorktrees(repoPath);
  if (worktrees.length === 0) return { ...base, ok: false, error: `无法读取本地仓库的 worktree 列表：${repoPath}` };

  if (kind === 'analysis') {
    if (pr.analysis?.status === 'running') return { ...base, ok: false, error: '分析任务仍在运行，无法删除分析目录' };
    const dir = String(pr.analysis?.worktreeDir || '');
    if (!dir) return { ...base, ok: true };
    const existing = worktrees.find(item => sameFsPath(item.path, dir));
    if (!existing) {
      if (await pathExists(dir)) return { ...base, ok: false, error: `分析目录存在但不是当前仓库的 worktree，已保留：${dir}` };
      pr.analysis.worktreeDir = '';
      clearCleanupWarningIfEmpty(pr);
      return { ...base, ok: true };
    }
    if (sameFsPath(existing.path, repoPath)) return { ...base, ok: false, error: `拒绝删除主仓库目录：${dir}` };
    const changes = await getWorktreeChanges(dir);
    if (changes.length > 0 && !options.force) return { ...base, ok: false, requiresConfirmation: true, changedFiles: changes.length };
    try {
      await cleanupAnalysisWorktree(repoPath, dir, { force: true });
    } catch (error) {
      return { ...base, ok: false, error: messageOf(error) };
    }
    pr.analysis.worktreeDir = '';
    clearCleanupWarningIfEmpty(pr);
    return { ...base, ok: true, removedWorktree: true, changedFiles: changes.length };
  }

  const fix = normalizeFix(pr.fix),
    dir = String(fix.worktreeDir || ''),
    existing = dir ? worktrees.find(item => sameFsPath(item.path, dir)) : undefined;
  if (dir && !existing && (await pathExists(dir))) return { ...base, ok: false, error: `修复工作区目录存在但不是当前仓库的 worktree，已保留：${dir}` };
  if (existing && sameFsPath(existing.path, repoPath)) return { ...base, ok: false, error: `拒绝删除主仓库目录：${dir}` };
  if (existing?.branch && fix.branch && existing.branch !== fix.branch)
    return { ...base, ok: false, error: `修复目录当前分支与记录不一致：${existing.branch} != ${fix.branch}` };
  const branch = String(existing?.branch || fix.branch || '');
  if (branch) {
    const owner = worktrees.find(item => item.branch === branch && !(existing && sameFsPath(item.path, existing.path)));
    if (owner) return { ...base, ok: false, branch, error: `本地修复分支 ${branch} 正在被其他工作区使用：${owner.path}` };
  }
  const changes = existing ? await getWorktreeChanges(dir) : [],
    branchExists = branch ? (await gitRun(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).ok : false;
  let extraCommits = 0;
  if (branchExists) {
    const count = fix.branchBase
      ? await gitRun(repoPath, ['rev-list', '--count', `${fix.branchBase}..refs/heads/${branch}`])
      : await gitRun(repoPath, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes']);
    if (count.ok) extraCommits = Number(count.stdout.trim()) || 0;
  }
  if (!options.force && (changes.length > 0 || extraCommits > 0))
    return { ...base, ok: false, requiresConfirmation: true, branch, changedFiles: changes.length, extraCommits };
  const result = await cleanupFixWorktree(repoPath, fix, 'force', { force: true });
  if (result.removed || (dir && !existing)) {
    fix.worktreeDir = '';
    fix.dirty = false;
    fix.stale = false;
  }
  if (result.branchRemoved) {
    fix.branch = '';
    fix.branchBase = '';
    fix.baseCommit = '';
  }
  pr.fix = fix;
  if (result.warning)
    return { ...base, ok: false, branch, removedWorktree: result.removed, removedBranch: result.branchRemoved, changedFiles: changes.length, extraCommits, error: result.warning };
  clearCleanupWarningIfEmpty(pr);
  return { ...base, ok: true, branch, removedWorktree: result.removed, removedBranch: result.branchRemoved, changedFiles: changes.length, extraCommits };
}
