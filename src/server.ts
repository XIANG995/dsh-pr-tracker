import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { simpleGit } from 'simple-git';
import { z } from 'zod';
import {
  analysisFingerprint,
  assistantTextFromRecords,
  attachFileLinks,
  autoAnalysisUsed,
  buildAnalysisPrompt,
  buildFixPrompt,
  buildLarkSendArgs,
  buildMergeableFeishuCard,
  buildPipelineFeishuCard,
  buildReviewFeishuCard,
  confirmMergeableReady,
  DEFAULT_POLL_WINDOW_END,
  DEFAULT_POLL_WINDOW_START,
  expandPathTemplate,
  extractAnalysisFromRecords,
  extractFeishuUserId,
  extractOwnedOpenPrs,
  extractPrCreates,
  extractPrObject,
  filterWorktreeStatus,
  findArrayWith,
  fixBranchName,
  isAiReviewPending,
  isAnalysisCurrent,
  isPollWindowTime,
  isPrMergeable,
  isReviewComment,
  isWithinPollWindow,
  mergeableNotificationFingerprint,
  mergeDiscoveryRepos,
  type MergeableConfirmation,
  needsFixComments,
  normalizeAnalysis,
  normalizeComment,
  normalizePollWindowTime,
  normalizePathTemplates,
  normalizePr,
  normalizeRun,
  parseGitCodeLogin,
  parseJsonLoose,
  parseLarkSendResult,
  parsePrRef,
  pipelineNotificationFingerprint,
  readSessionToolResult,
  reviewNotificationFingerprint,
  summarizePipelineForHead,
  syncAnalysisDecisions,
  validatePathTemplate,
  worktreeDirName
} from './core.js';
import { openStore, type TrackerStore } from './store.js';

// `src/server.ts` and the emitted `dist/server.js` are both one level below the package root.
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const DB_FILE = path.join(DATA_DIR, 'pr-tracker.db');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const API_PATH = '/pr-tracker/api';
const COMMAND = process.platform === 'win32' ? 'gitcode.exe' : 'gitcode';
const AUTH_MESSAGE = 'gitcode CLI 未登录，请执行 gitcode auth login（或配置 GC_TOKEN）';
const INSTALL_MODES = ['on-demand', 'before-fix', 'never'] as const;
const LARK_AUTH_ERROR = '未找到 lark-cli，请先安装并加入 PATH，或配置 feishu.larkCliPath';

type InstallMode = (typeof INSTALL_MODES)[number];
type Pr = Record<string, any>;

const asRecord = (value: unknown): Record<string, any> => (value && typeof value === 'object' ? (value as Record<string, any>) : {});
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const clampNumber = (value: unknown, fallback: number, min: number, max: number): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
};
const toBoolean = (value: unknown): boolean => value !== false && value !== 'false' && value !== 0 && value !== '0';
const clipError = (text: string): string => (text.length > 600 ? `${text.slice(0, 600)}…` : text);

// Inputs are normalised at the boundary; everything below works on the validated shapes.
const stringField = z.preprocess(value => (typeof value === 'string' ? value : ''), z.string());
const trimmedStringField = z.preprocess(value => (typeof value === 'string' ? value.trim() : ''), z.string());
const boolField = z.preprocess(toBoolean, z.boolean());
const numberField = z.preprocess(value => Number(value), z.number());
const templateListField = z.preprocess(value => {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  return list.map(item => String(item ?? '').trim()).filter(Boolean);
}, z.array(z.string()));
const modelField = z.preprocess(normalizeAnalysisModel, z.object({ provider: z.string(), model: z.string() }).nullable());
const installField = z.preprocess(normalizeInstallDependencies, z.enum(INSTALL_MODES));
const runtimeConfigSchema = z.object({
  localRepoRoot: z.preprocess(value => String(value ?? '').trim(), z.string()),
  localPathTemplates: z.preprocess(normalizePathTemplates, z.array(z.string())),
  pollIntervalSeconds: z.preprocess(value => clampNumber(value, 60, 10, 3600), z.number()),
  pollWindowStart: z.preprocess(value => normalizePollWindowTime(value, DEFAULT_POLL_WINDOW_START), z.string()),
  pollWindowEnd: z.preprocess(value => normalizePollWindowTime(value, DEFAULT_POLL_WINDOW_END), z.string()),
  autoAnalysis: boolField,
  deleteFixBranchOnMerge: boolField,
  analysisTimeoutSeconds: z.preprocess(value => clampNumber(value, 600, 30, 3600), z.number()),
  analysisModel: modelField,
  installDependencies: installField
}).refine(cfg => cfg.pollWindowStart !== cfg.pollWindowEnd, { path: ['pollWindowEnd'], message: '轮询开始时间和结束时间不能相同' });
type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;
const notifyItemSchema = z.object({ fingerprint: stringField, sentAt: stringField, messageId: stringField, chatId: stringField, error: stringField, lastAttemptAt: stringField });
const notifyValueSchema = z.preprocess(value => asRecord(value), notifyItemSchema);
const notifySchema = z.preprocess(value => asRecord(value), z.object({ pipeline: notifyValueSchema, review: notifyValueSchema, mergeable: notifyValueSchema }));
type NotifyState = z.infer<typeof notifySchema>;
const feishuConfigSchema = z
  .object({
    enabled: z.preprocess(value => value === true, z.boolean()),
    recipient: trimmedStringField,
    userId: z.preprocess(value => (typeof value === 'string' ? value.trim() : null), z.string().nullable()),
    identity: z.preprocess(value => (value === 'user' ? 'user' : 'bot'), z.enum(['user', 'bot'])),
    notifyPipeline: z.preprocess(value => value !== false, z.boolean()),
    notifyReview: z.preprocess(value => value !== false, z.boolean()),
    notifyMergeable: z.preprocess(value => value !== false, z.boolean()),
    maxItems: z.preprocess(value => clampNumber(value, 5, 1, 20), z.number()),
    larkCliPath: trimmedStringField,
    timeoutMs: z.preprocess(value => clampNumber(value, 30000, 3000, 120000), z.number())
  })
  .transform(cfg => ({
    ...cfg,
    recipient: cfg.recipient || 'current-user',
    userId: cfg.userId !== null ? cfg.userId : /^ou_/.test(cfg.recipient) ? cfg.recipient : ''
  }));
type FeishuConfig = z.infer<typeof feishuConfigSchema>;

function normalizeAnalysisModel(raw: unknown): { provider: string; model: string } | null {
  if (typeof raw === 'string') {
    const text = raw.trim(),
      slash = text.indexOf('/');
    return slash > 0 && slash < text.length - 1 ? { provider: text.slice(0, slash), model: text.slice(slash + 1) } : null;
  }
  const source = asRecord(raw);
  const provider = typeof source.provider === 'string' ? source.provider.trim() : '',
    model = typeof source.model === 'string' ? source.model.trim() : '';
  return provider && model ? { provider, model } : null;
}
function normalizeInstallDependencies(raw: unknown): InstallMode {
  const value = String(raw ?? '').trim();
  return (INSTALL_MODES as readonly string[]).includes(value) ? (value as InstallMode) : 'on-demand';
}
export function normalizeRuntimeConfig(raw: unknown, base?: unknown): RuntimeConfig {
  return runtimeConfigSchema.parse({ ...asRecord(base), ...asRecord(raw) });
}
const normalizeFeishuConfig = (raw: unknown): FeishuConfig => feishuConfigSchema.parse(asRecord(raw));
const normalizeNotify = (raw: unknown): NotifyState => notifySchema.parse(raw);
function emptyAnalysis(): Pr {
  return { status: 'idle', fingerprint: '', summary: '', items: [], sessionId: '', startedAt: '', finishedAt: '', error: '', worktreeDir: '', sourceCommit: '', usedLatest: false, autoAnalyzed: false };
}
const emptyPipeline = (): Pr => ({ runs: [], status: 'none', updatedAt: '', error: '' });
function createPrRecord(base: Pr, overrides: Pr, now: string): Pr {
  return {
    lastRefreshedAt: '',
    error: '',
    pipeline: emptyPipeline(),
    pipelineHint: '',
    comments: [],
    commentsPulledAt: '',
    commentsError: '',
    notify: normalizeNotify(null),
    fix: normalizeFix(null),
    analysis: emptyAnalysis(),
    recordedAt: now,
    ...base,
    ...overrides
  };
}

async function runProcess(command: string, args: string[], options: any = {}): Promise<{ status: number; stdout: string; stderr: string; spawnError: string }> {
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 30000);
  try {
    const result = await execa(command, args, {
      cwd: options.cwd || undefined,
      stdin: 'ignore',
      timeout: timeoutMs,
      reject: false,
      windowsHide: true,
      shell: Boolean(options.shell),
      env: process.env
    });
    const spawnError = result.timedOut ? options.timeoutMessage || `命令执行超时（${timeoutMs}ms）` : result.failed && result.exitCode === undefined ? result.shortMessage || 'spawn error' : '';
    return {
      status: result.exitCode ?? -1,
      stdout: String(result.stdout || '').slice(0, options.stdoutLimit ?? 2_000_000),
      stderr: String(result.stderr || '').slice(0, options.stderrLimit ?? 1_000_000),
      spawnError
    };
  } catch (error) {
    return { status: -1, stdout: '', stderr: '', spawnError: messageOf(error) };
  }
}
async function runGitcode(args: string[], cwd?: string): Promise<{ status: number; stdout: string; stderr: string; spawnError: string; auth: boolean }> {
  const result = await runProcess(COMMAND, args, { cwd, timeoutMs: 30000, stdoutLimit: 4_000_000, timeoutMessage: 'gitcode 命令执行超时' });
  const all = `${result.stdout}\n${result.stderr}`;
  return { ...result, auth: /not authenticated|not logged[ -]?in|未登录|gc auth login|gitcode auth login/i.test(all) };
}
function cleanError(result: Partial<{ auth: boolean; spawnError: string; stderr: string; stdout: string }> | null | undefined): string {
  if (!result) return '';
  if (result.auth) return AUTH_MESSAGE;
  return clipError(String(result.spawnError || result.stderr || result.stdout || '').trim());
}
const larkCliError = (result: any): string => clipError(String(result?.spawnError || result?.stderr || result?.stdout || '').trim());

function collectText(result: any): string {
  const parts: string[] = [];
  const visit = (value: any, depth = 0): void => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      for (const key of ['text', 'content', 'value', 'message', 'stdout', 'stderr', 'output']) {
        if (key in value) visit(value[key], depth + 1);
      }
    }
  };
  visit(result?.content);
  visit(result?.value);
  return parts.join('\n');
}
function readBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('请求体过大'));
        try {
          req.destroy?.();
        } catch {
          /* ignore */
        }
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('请求体不是有效 JSON'));
      }
    });
    req.on('error', reject);
  });
}
const sameFsPath = (left: unknown, right: unknown): boolean => {
  const a = path.resolve(String(left || '')),
    b = path.resolve(String(right || ''));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};
const fsPathKey = (value: unknown): string => {
  const resolved = path.resolve(String(value || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
function repoUrlMatches(origin: unknown, owner: unknown, repoName: unknown): boolean {
  if (!origin || !owner || !repoName) return false;
  const escape = (value: unknown): string => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[/:])${escape(owner)}/${escape(repoName)}(?:\\.git)?(?:$|[/?#])`, 'i').test(String(origin));
}
function isPathWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
const pathExists = async (target: string): Promise<boolean> => {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
};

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
const gitValue = async (dir: string, args: string[]): Promise<string> => {
  const result = await gitRun(dir, args);
  return result.ok ? result.stdout.trim() : '';
};
async function listGitWorktrees(repoPath: string): Promise<Array<{ path: string; head: string; branch: string; detached: boolean }>> {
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
async function getWorktreeChanges(dir: string): Promise<string[]> {
  const result = await gitRun(dir, ['status', '--porcelain', '--untracked-files=all'], 30000);
  if (!result.ok) return [`(git status 失败：${clipError(result.error) || '未知错误'})`];
  return filterWorktreeStatus(result.stdout);
}
async function readGitRemotes(repoPath: string): Promise<Array<{ name: string; url: string }>> {
  try {
    const remotes = await simpleGit({ baseDir: repoPath, timeout: { block: 15000 } }).getRemotes(true);
    return remotes.map(remote => ({ name: remote.name, url: remote.refs.fetch || remote.refs.push || '' })).filter(remote => Boolean(remote.url));
  } catch {
    return [];
  }
}
async function findMatchingRemote(repoPath: string, pr: Pr): Promise<string> {
  const [owner = '', repoName = ''] = String(pr?.headRepo || pr?.repo || '').split('/');
  if (!owner || !repoName) return '';
  return (await readGitRemotes(repoPath)).find(remote => repoUrlMatches(remote.url, owner, repoName))?.name || '';
}

async function resolvePrCommit(repoPath: string, pr: Pr): Promise<{ commit: string; usedLatest: boolean }> {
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
function worktreeTarget(pr: Pr, repoPath: string, workspaceDir: string, kind: 'analysis' | 'fix') {
  const repoName = String(pr?.repoName || String(pr?.repo || '').split('/')[1] || path.basename(String(repoPath || '')) || 'repo');
  const root = path.join(path.resolve(String(workspaceDir)), '.worktrees');
  return { repoName, root, dir: path.join(root, worktreeDirName({ repoName, number: pr.number, kind })) };
}
async function prepareAnalysisWorktree(pr: Pr, repoPath: string, workspaceDir: string): Promise<{ dir: string; commit: string; usedLatest: boolean }> {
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
async function prepareFixWorktree(pr: Pr, repoPath: string, workspaceDir: string): Promise<any> {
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
type FixBranchCleanup = 'safe' | 'keep' | 'force';

async function cleanupFixBranch(repoPath: string, fix: Pr, mode: FixBranchCleanup): Promise<{ branchRemoved: boolean; warning: string }> {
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
async function installWorktreeDependencies(dir: string): Promise<{ skipped: boolean; reason?: string; command: string }> {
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

function normalizeFix(raw: unknown): Pr {
  const source = asRecord(raw),
    fix: Pr = {};
  for (const key of ['worktreeDir', 'branch', 'sourceBranch', 'sourceRepo', 'remote', 'baseCommit', 'branchBase', 'sessionId', 'startedAt', 'installMode', 'installCommand', 'installError'])
    fix[key] = String(source[key] || '');
  for (const key of ['stale', 'dirty', 'reusedWorktree', 'usedLatest']) fix[key] = source[key] === true;
  return fix;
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

function clearCleanupWarningIfEmpty(pr: Pr): void {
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

function normalizeStoredPr(pr: Pr): Pr {
  const raw: any = asRecord(pr?.analysis),
    str = (value: unknown): string => (typeof value === 'string' ? value : '');
  const items = Array.isArray(raw.items)
    ? raw.items
        .map((item: any) => ({
          commentId: String(item?.commentId ?? item?.comment_id ?? item?.id ?? ''),
          verdict: ['needs-fix', 'no-fix', 'uncertain'].includes(item?.verdict) ? item.verdict : 'uncertain',
          reason: String(item?.reason ?? ''),
          suggestion: String(item?.suggestion ?? '')
        }))
        .filter((item: any) => item.commentId)
    : [];
  const analysis: any = {
    status: ['idle', 'running', 'done', 'error'].includes(raw.status) ? raw.status : 'idle',
    fingerprint: str(raw.fingerprint),
    summary: str(raw.summary),
    items,
    sessionId: str(raw.sessionId),
    startedAt: str(raw.startedAt),
    finishedAt: str(raw.finishedAt),
    error: str(raw.error),
    worktreeDir: str(raw.worktreeDir),
    sourceCommit: str(raw.sourceCommit),
    usedLatest: raw.usedLatest === true,
    autoAnalyzed: autoAnalysisUsed(raw)
  };
  if (analysis.status === 'running') {
    analysis.status = 'idle';
    analysis.startedAt = '';
    analysis.error = '';
  }
  const pipeline =
    pr?.pipeline && typeof pr.pipeline === 'object'
      ? {
          runs: Array.isArray(pr.pipeline.runs)
            ? pr.pipeline.runs.map((run: any) => {
                const item = { ...run, headSha: String(run.headSha || run.head_sha || run.sha || '') };
                if (!item.url && item.id && /^[^/\s]+\/[^/\s]+$/.test(String(pr?.repo ?? ''))) item.url = `https://gitcode.com/${pr.repo}/actions/runs/${item.id}`;
                return item;
              })
            : [],
          status: pr.pipeline.status || 'none',
          updatedAt: pr.pipeline.updatedAt || '',
          error: pr.pipeline.error || ''
        }
      : { ...emptyPipeline(), status: pr?.pipelineHint || 'none' };
  const comments = Array.isArray(pr?.comments)
    ? pr.comments.map((comment: any, index: number) => {
        const normalized = normalizeComment(comment, pr?.repo, pr?.number ?? '', index),
          analyzed = items.find((item: any) => item.commentId === String(comment?.id));
        let decision = 'ignored';
        if (normalized.isReview && !normalized.resolved)
          decision =
            comment?.manualDecision === true
              ? comment.decision === 'needs-fix'
                ? 'needs-fix'
                : 'ignored'
              : analysis.status === 'done' && analyzed
                ? analyzed.verdict === 'needs-fix'
                  ? 'needs-fix'
                  : 'ignored'
                : normalized.decision === 'needs-fix' && comment?.decision === 'needs-fix'
                  ? 'needs-fix'
                  : 'ignored';
        return { ...normalized, decision, manualDecision: Boolean(comment?.manualDecision), isNew: Boolean(comment?.isNew) };
      })
    : [];
  const { commentsFile: _legacyCommentsFile, ...restPr } = pr || {},
    headRepo = String(pr?.headRepo || pr?.repo || '');
  return {
    ...restPr,
    cwd: pr?.cwd || '',
    repoPath: pr?.repoPath || '',
    headRepo,
    headOwner: String(pr?.headOwner || headRepo.split('/')[0] || ''),
    headRepoUrl: String(pr?.headRepoUrl || ''),
    workspaceDir: String(pr?.workspaceDir || ''),
    fix: normalizeFix(pr?.fix),
    pipeline,
    comments,
    analysis,
    notify: normalizeNotify(pr?.notify)
  };
}
async function cleanupLegacyJsonFiles(): Promise<void> {
  const names = new Set(['state.json', 'state.json.pre-sqlite.bak']);
  try {
    for (const name of await fsp.readdir(DATA_DIR)) {
      if (!names.has(name) && !/^[A-Za-z0-9_.-]+__pr\d+\.json$/.test(name)) continue;
      await fsp.unlink(path.join(DATA_DIR, name)).catch(() => {});
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn('[dsh-pr-tracker] cleanup legacy json failed:', messageOf(error));
  }
}
function summarizePr(pr: Pr): Pr {
  const comments = Array.isArray(pr.comments) ? pr.comments : [],
    ai = comments.filter((comment: any) => comment.isAi && comment.isReview);
  const needs = ai.filter((comment: any) => comment.decision === 'needs-fix'),
    analysis = asRecord(pr.analysis),
    fingerprint = analysisFingerprint(comments);
  return {
    key: pr.key,
    repo: pr.repo,
    owner: pr.owner,
    repoName: pr.repoName,
    number: pr.number,
    url: pr.url,
    title: pr.title || `PR #${pr.number}`,
    state: pr.state || 'unknown',
    branch: pr.branch || '',
    base: pr.base || '',
    author: pr.author || '',
    headRepo: pr.headRepo || pr.repo || '',
    headOwner: pr.headOwner || String(pr.headRepo || pr.repo || '').split('/')[0] || '',
    headRepoUrl: pr.headRepoUrl || '',
    cwd: pr.cwd || '',
    repoPath: pr.repoPath || '',
    workspaceDir: pr.workspaceDir || '',
    createdAt: pr.createdAt || '',
    recordedAt: pr.recordedAt || '',
    lastRefreshedAt: pr.lastRefreshedAt || '',
    error: pr.error || '',
    pipelineStatus: pr.pipeline?.status || pr.pipelineHint || 'none',
    pipelineUpdatedAt: pr.pipeline?.updatedAt || '',
    pipelineError: pr.pipeline?.error || '',
    runCount: pr.pipeline?.runs?.length || 0,
    aiCount: ai.length,
    needsFixCount: needs.length,
    mergeable: isPrMergeable(pr),
    reviewPending: isAiReviewPending(comments),
    newCount: ai.filter((comment: any) => comment.isNew && comment.decision === 'needs-fix').length,
    commentCount: comments.length,
    commentsPulledAt: pr.commentsPulledAt || '',
    commentsError: pr.commentsError || '',
    analysisStatus: analysis.status || 'idle',
    analysisSummary: analysis.summary || '',
    analysisError: analysis.error || '',
    analysisStartedAt: analysis.startedAt || '',
    analysisFinishedAt: analysis.finishedAt || '',
    analysisItemCount: Array.isArray(analysis.items) ? analysis.items.length : 0,
    analysisStale: Boolean(analysis.fingerprint && analysis.fingerprint !== fingerprint),
    analysisWorktreeDir: analysis.worktreeDir || '',
    analysisSourceCommit: analysis.sourceCommit || '',
    analysisUsedLatest: Boolean(analysis.usedLatest),
    fixWorktreeDir: pr.fix?.worktreeDir || '',
    fixBranch: pr.fix?.branch || '',
    fixSessionId: pr.fix?.sessionId || '',
    fixStale: Boolean(pr.fix?.stale),
    fixDirty: Boolean(pr.fix?.dirty),
    cleanupWarning: pr.cleanupWarning || '',
    notify: normalizeNotify(pr.notify)
  };
}
function detailPr(pr: Pr): Pr {
  const runs = (pr.pipeline?.runs || []).slice(),
    analysis = asRecord(pr.analysis);
  return {
    ...summarizePr(pr),
    pipelineHint: pr.pipelineHint || '',
    pipeline: { status: pr.pipeline?.status || pr.pipelineHint || 'none', updatedAt: pr.pipeline?.updatedAt || '', error: pr.pipeline?.error || '', runs },
    runs,
    comments: (pr.comments || []).map((comment: any) => ({ ...comment })),
    analysis: {
      status: analysis.status || 'idle',
      fingerprint: analysis.fingerprint || '',
      summary: analysis.summary || '',
      items: Array.isArray(analysis.items) ? analysis.items.map((item: any) => ({ ...item })) : [],
      sessionId: analysis.sessionId || '',
      startedAt: analysis.startedAt || '',
      finishedAt: analysis.finishedAt || '',
      error: analysis.error || '',
      worktreeDir: analysis.worktreeDir || '',
      sourceCommit: analysis.sourceCommit || '',
      usedLatest: Boolean(analysis.usedLatest),
      stale: Boolean(analysis.fingerprint && analysis.fingerprint !== analysisFingerprint(pr.comments || []))
    },
    fix: normalizeFix(pr.fix)
  };
}
async function fetchPrFiles(pr: Pr, cwd?: string): Promise<any[]> {
  const repoParts = String(pr?.repo || '').split('/');
  if (repoParts.length !== 2) return [];
  const files: any[] = [],
    seen = new Set<string>();
  for (let page = 1; page <= 20; page += 1) {
    const result = await runGitcode(['api', `repos/${repoParts[0]}/${repoParts[1]}/pulls/${pr.number}/files?per_page=100&page=${page}`], cwd);
    if (result.auth || result.status !== 0) break;
    const parsed: any = parseJsonLoose(result.stdout);
    const array: any[] = Array.isArray(parsed) ? parsed : (findArrayWith(parsed, (item: any) => ['filename', 'new_path', 'patch', 'path'].some(key => key in item)) ?? []);
    if (!Array.isArray(array) || array.length === 0) break;
    let added = 0;
    for (const item of array) {
      const key = String(item?.filename || item?.new_path || item?.path || '');
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      files.push(item);
      added += 1;
    }
    if (added === 0 || array.length < 100) break;
  }
  return files;
}

export const inject = ['webServer', 'timer', 'sessionController', 'workspaceRegistry', 'tools', 'agents', 'llm'];

export function apply(ctx: any, config: any): void {
  const baseConfig = normalizeRuntimeConfig(config);
  const currentConfig = { ...baseConfig, localPathTemplates: [...baseConfig.localPathTemplates] };
  const feishu = normalizeFeishuConfig(config?.feishu);
  const state = { prs: [] as Pr[], authError: '', updatedAt: '' };
  const discovery = { repos: [] as string[], errors: [] as string[], updatedAt: '' };
  const analysisJobs = new Map<string, Promise<void>>(),
    notifyJobs = new Map<string, Promise<void>>();
  const mergeableReady = new Map<string, MergeableConfirmation>();
  let loadPromise: Promise<void> | null = null,
    refreshing: Promise<void> | null = null,
    persistChain = Promise.resolve();
  let analysisChain = Promise.resolve(),
    gitCodeLogin = '',
    configLoadPromise: Promise<void> | null = null,
    larkUserIdCache = '';
  let larkBinary: { command: string; argsPrefix: string[] } | null = null,
    pollTimerDispose: (() => void) | null = null,
    restartPollTimer: (() => void) | null = null;
  let store: TrackerStore | null = null;
  const isConfigured = (): boolean => Boolean(currentConfig.localRepoRoot.trim());
  const ensureStore = (): TrackerStore => store || (store = openStore(DB_FILE));
  const publicConfig = () => ({ ...currentConfig, localPathTemplates: [...currentConfig.localPathTemplates], analysisModel: currentConfig.analysisModel ? { ...currentConfig.analysisModel } : null });
  const applyRuntimeConfig = (raw: unknown): void => {
    const next = normalizeRuntimeConfig(raw, currentConfig);
    Object.assign(currentConfig, next, { localPathTemplates: [...next.localPathTemplates], analysisModel: next.analysisModel ? { ...next.analysisModel } : null });
    if (restartPollTimer) restartPollTimer();
  };
  const ensureConfigLoaded = (): Promise<void> =>
    configLoadPromise ||
    (configLoadPromise = (async () => {
      try {
        const parsed: unknown = JSON.parse(await fsp.readFile(CONFIG_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) applyRuntimeConfig(parsed);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn('[dsh-pr-tracker] load config failed:', messageOf(error));
      }
    })());
  const persist = (): Promise<void> => {
    persistChain = persistChain
      .then(() => {
        ensureStore().saveState({ prs: state.prs, authError: state.authError, updatedAt: state.updatedAt } as any);
      })
      .catch(error => console.warn('[dsh-pr-tracker] save state failed:', messageOf(error)));
    return persistChain;
  };
  const touch = async (): Promise<void> => {
    state.updatedAt = new Date().toISOString();
    await persist();
  };
  const ensureLoaded = (): Promise<void> =>
    loadPromise ||
    (loadPromise = (async () => {
      await ensureConfigLoaded();
      const db = ensureStore();
      let loaded: any = db.loadState();
      const migrated = db.getMeta('jsonMigrationDone') === '1';
      let cleanupJson = migrated;
      if (!migrated) {
        let migrationOk = true;
        if (db.count('prs') === 0) {
          try {
            const parsed: any = JSON.parse(await fsp.readFile(STATE_FILE, 'utf8')),
              legacyPrs: any[] = Array.isArray(parsed?.prs) ? parsed.prs : [];
            for (const item of legacyPrs) {
              if (Array.isArray(item?.comments) && item.comments.length > 0) continue;
              try {
                const owner = String(item?.owner || String(item?.repo || '').split('/')[0] || ''),
                  repoName = String(item?.repoName || String(item?.repo || '').split('/')[1] || '');
                const file = path.join(DATA_DIR, `${owner}__${repoName}__pr${item?.number}.json`),
                  commentsParsed: any = JSON.parse(await fsp.readFile(file, 'utf8'));
                if (Array.isArray(commentsParsed?.comments) && commentsParsed.comments.length > 0) {
                  item.comments = commentsParsed.comments;
                  item.commentsFile = file;
                }
              } catch {
                /* comments export file is optional */
              }
            }
            loaded = {
              prs: legacyPrs.map(normalizeStoredPr),
              authError: typeof parsed?.authError === 'string' ? parsed.authError : '',
              updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : ''
            };
            db.saveState(loaded);
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
              migrationOk = false;
              console.warn('[dsh-pr-tracker] migrate state failed:', messageOf(error));
            }
          }
        }
        if (migrationOk) {
          db.setMeta('jsonMigrationDone', '1');
          cleanupJson = true;
        }
        loaded = db.loadState();
      }
      if (cleanupJson) await cleanupLegacyJsonFiles();
      state.prs = loaded.prs;
      state.authError = loaded.authError;
      state.updatedAt = loaded.updatedAt;
      state.prs = state.prs.map(normalizeStoredPr);
      for (const pr of state.prs) {
        try {
          await ensurePrLocalPath(pr);
        } catch (error) {
          console.warn('[dsh-pr-tracker] resolve local path failed:', messageOf(error));
        }
      }
    })());
  const isDirectory = async (target: string): Promise<boolean> => {
    try {
      return (await fsp.stat(target)).isDirectory();
    } catch {
      return false;
    }
  };
  const listSessions = async (): Promise<any[]> => {
    const result = await ctx.sessionController.list({}, AbortSignal.timeout(5000));
    return result?.items ?? result?.sessions ?? (Array.isArray(result) ? result : []);
  };
  const sessionCwd = async (sessionId: string): Promise<string> => {
    if (!sessionId) return '';
    try {
      const found = (await listSessions()).find((item: any) => item?.sessionId === sessionId || item?.id === sessionId);
      return found?.cwd || '';
    } catch {
      return '';
    }
  };
  // Read .git metadata for discovery/path matching; actual git work (fetch, worktree, status) uses simple-git below.
  const readGitOrigin = async (dir: string): Promise<{ hasGit: boolean; origin: string; origins: string[]; remotes: Array<{ name: string; url: string }> }> => {
    if (!(await pathExists(path.join(dir, '.git')))) return { hasGit: false, origin: '', origins: [], remotes: [] };
    const remotes = await readGitRemotes(dir);
    return { hasGit: true, origin: remotes[0]?.url || '', origins: remotes.map(remote => remote.url), remotes };
  };
  const listDiscoveryRepos = async (): Promise<string[]> => {
    const candidateDirs = new Set<string>();
    try {
      const workspaces = typeof ctx.workspaceRegistry?.list === 'function' ? ctx.workspaceRegistry.list() : [];
      for (const workspace of workspaces || []) if (workspace?.path) candidateDirs.add(path.resolve(String(workspace.path)));
    } catch {
      /* configured root remains available */
    }
    const root = String(currentConfig.localRepoRoot || '').trim();
    if (root) {
      const baseDir = path.resolve(root),
        baseGit = await readGitOrigin(baseDir);
      if (baseGit.hasGit) candidateDirs.add(baseDir);
      // Only immediate children of the explicitly configured root are inspected.
      else
        try {
          for (const entry of await fsp.readdir(baseDir, { withFileTypes: true })) if (entry.isDirectory() && !entry.name.startsWith('.')) candidateDirs.add(path.join(baseDir, entry.name));
        } catch (error) {
          console.warn('[dsh-pr-tracker] list local repositories failed:', messageOf(error));
        }
    }
    const remoteSets: Array<Array<{ name: string; url: string }>> = [];
    for (const dir of candidateDirs) {
      const git = await readGitOrigin(dir);
      if (git.hasGit && git.remotes.length > 0) remoteSets.push(git.remotes);
    }
    return mergeDiscoveryRepos(
      state.prs.map(pr => pr.repo),
      remoteSets
    );
  };
  const originMatchesRepo = (origin: unknown, owner: unknown, repoName: unknown): boolean => (!origin || !owner || !repoName ? true : repoUrlMatches(origin, owner, repoName));
  const validateRepoDir = async (dir: string, ref: any, options: any = {}): Promise<boolean> => {
    try {
      if (!(await fsp.stat(dir)).isDirectory()) return false;
    } catch {
      return false;
    }
    const git = await readGitOrigin(dir);
    if (options.requireGit && !git.hasGit) return false;
    const origins = Array.isArray(git.origins) && git.origins.length > 0 ? git.origins : [git.origin].filter(Boolean);
    return origins.length === 0 || origins.some(origin => originMatchesRepo(origin, ref?.owner, ref?.repoName));
  };
  const resolveRepoPath = async (ref: any, cwd: string): Promise<string> => {
    const owner = typeof ref === 'string' ? '' : String(ref?.owner || ''),
      repoName = typeof ref === 'string' ? String(ref) : String(ref?.repoName || '');
    if (!repoName) return '';
    const info = { owner, repoName };
    try {
      const workspaces = typeof ctx.workspaceRegistry?.list === 'function' ? ctx.workspaceRegistry.list() : [];
      const byName = (workspaces || []).find((w: any) => w?.path && path.basename(w.path).toLowerCase() === repoName.toLowerCase());
      if (byName?.path && (await validateRepoDir(byName.path, info))) return byName.path;
    } catch {
      /* fall through to configured templates */
    }
    if (cwd) {
      for (const candidate of [cwd, path.join(cwd, repoName)]) {
        if (path.basename(candidate).toLowerCase() !== repoName.toLowerCase()) continue;
        if (await validateRepoDir(candidate, info)) return candidate;
      }
    }
    const baseDir = currentConfig.localRepoRoot ? path.resolve(currentConfig.localRepoRoot) : '';
    if (!baseDir) return '';
    if (path.basename(baseDir).toLowerCase() === repoName.toLowerCase() && (await validateRepoDir(baseDir, info, { requireGit: true }))) return baseDir;
    for (const template of currentConfig.localPathTemplates) {
      const candidate = path.resolve(expandPathTemplate(template, { baseDir, owner, repoName }));
      if (!isPathWithin(baseDir, candidate) || sameFsPath(baseDir, candidate)) continue;
      if (await validateRepoDir(candidate, info, { requireGit: true })) return candidate;
    }
    return '';
  };
  const ensurePrLocalPath = async (pr: Pr): Promise<string> => {
    if (!pr) return '';
    const beforeRepo = pr.repoPath || '',
      beforeCwd = pr.cwd || '';
    let repoPath = beforeRepo && (await isDirectory(beforeRepo)) ? beforeRepo : '';
    if (!repoPath) repoPath = await resolveRepoPath(pr, pr.cwd || '');
    if (repoPath) pr.repoPath = repoPath;
    const cwdOk = pr.cwd ? await isDirectory(pr.cwd) : false;
    if (repoPath && (!pr.cwd || !cwdOk)) pr.cwd = repoPath;
    else if (!pr.cwd && currentConfig.localRepoRoot && (await isDirectory(currentConfig.localRepoRoot))) pr.cwd = currentConfig.localRepoRoot;
    if (pr.repoPath !== beforeRepo || pr.cwd !== beforeCwd) await persist();
    return repoPath;
  };
  const ensureNotify = (pr: Pr): NotifyState => {
    if (!pr.notify || typeof pr.notify !== 'object') pr.notify = normalizeNotify(null);
    for (const kind of ['pipeline', 'review', 'mergeable'] as const) if (!pr.notify[kind] || typeof pr.notify[kind] !== 'object') pr.notify[kind] = normalizeNotify(null)[kind];
    return pr.notify;
  };
  const ensureFix = (pr: Pr): Pr => {
    if (!pr.fix || typeof pr.fix !== 'object') pr.fix = normalizeFix(null);
    return pr.fix;
  };
  const ensureAnalysis = (pr: Pr): Pr => {
    if (!pr.analysis || typeof pr.analysis !== 'object') pr.analysis = emptyAnalysis();
    return Object.assign(pr.analysis, {
      worktreeDir: typeof pr.analysis.worktreeDir === 'string' ? pr.analysis.worktreeDir : '',
      sourceCommit: typeof pr.analysis.sourceCommit === 'string' ? pr.analysis.sourceCommit : '',
      usedLatest: typeof pr.analysis.usedLatest === 'boolean' ? pr.analysis.usedLatest : false,
      autoAnalyzed: autoAnalysisUsed(pr.analysis)
    });
  };
  const withinRetryWindow = (lastAttemptAt: string): boolean => {
    const timestamp = Date.parse(String(lastAttemptAt || ''));
    return Number.isFinite(timestamp) && Date.now() - timestamp < 5 * 60 * 1000;
  };
  const resetMergeableReady = (pr?: Pr | null): void => {
    if (pr?.key) mergeableReady.delete(String(pr.key));
  };
  const resolveLarkBinary = async (): Promise<{ command: string; argsPrefix: string[] } | null> => {
    if (larkBinary) return larkBinary;
    const configured = feishu.larkCliPath || process.env.LARK_CLI_BIN || process.env.LARK_CLI_PATH || '';
    if (configured) return (larkBinary = { command: configured, argsPrefix: [] });
    if (process.platform !== 'win32') return (larkBinary = { command: 'lark-cli', argsPrefix: [] });
    for (const target of ['lark-cli.exe', 'lark-cli.cmd', 'lark-cli']) {
      const found = await runProcess('where.exe', [target], { timeoutMs: 5000 });
      if (found.status !== 0) continue;
      for (const raw of found.stdout.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (/\.exe$/i.test(line)) return (larkBinary = { command: line, argsPrefix: [] });
        if (/\.(?:cmd|bat)$/i.test(line)) {
          const dir = path.join(path.dirname(line), 'node_modules', '@larksuite', 'cli');
          const exe = path.join(dir, 'bin', 'lark-cli.exe'),
            js = path.join(dir, 'scripts', 'run.js');
          if (await pathExists(exe)) return (larkBinary = { command: exe, argsPrefix: [] });
          if (await pathExists(js)) return (larkBinary = { command: process.execPath, argsPrefix: [js] });
        }
        if (await pathExists(line)) return (larkBinary = { command: line, argsPrefix: [] });
      }
    }
    return null;
  };
  const runLarkCli = async (args: string[]): Promise<any> => {
    const binary = await resolveLarkBinary();
    if (!binary) return { status: -1, stdout: '', stderr: '', spawnError: LARK_AUTH_ERROR };
    return runProcess(binary.command, [...binary.argsPrefix, ...args], { timeoutMs: feishu.timeoutMs });
  };
  const resolveFeishuUserId = async (): Promise<string> => {
    if (feishu.userId) return feishu.userId;
    if (larkUserIdCache) return larkUserIdCache;
    const result = await runLarkCli(['auth', 'status', '--json']);
    if (result.status !== 0) throw new Error(`获取当前飞书用户失败：${larkCliError(result)}`);
    const parsed: any = parseJsonLoose(result.stdout),
      user = parsed?.identities?.user;
    // Bot notifications only need open_id: user DPoP may be unavailable while bot identity still works.
    if (user && user.available === false && feishu.identity === 'user') throw new Error(user.message || '当前飞书用户身份不可用，请先执行 lark-cli auth login');
    const id = extractFeishuUserId(parsed);
    if (!id) throw new Error('未找到当前飞书用户 open_id，请先执行 lark-cli auth login');
    larkUserIdCache = id;
    return id;
  };
  type NotifyKind = 'pipeline' | 'review' | 'mergeable';
  const notifyKeyPrefix: Record<NotifyKind, string> = { pipeline: 'p', review: 'r', mergeable: 'm' };
  const sendFeishuCard = async (pr: Pr, kind: NotifyKind, card: unknown, fingerprint: string): Promise<void> => {
    const notify = ensureNotify(pr)[kind],
      jobKey = `${pr.key}:${kind}`,
      existing = notifyJobs.get(jobKey);
    if (existing) return existing;
    notify.lastAttemptAt = new Date().toISOString();
    const job = resolveFeishuUserId()
      .then(async userId => {
        const result = await runLarkCli(buildLarkSendArgs({ userId, identity: feishu.identity, card, idempotencyKey: `dshpr-${notifyKeyPrefix[kind]}-${fingerprint}` }));
        const parsed: any = parseLarkSendResult(result.stdout);
        if (result.status !== 0 || !parsed.ok) throw new Error(parsed.error || larkCliError(result) || `lark-cli 退出码 ${result.status}`);
        notify.fingerprint = fingerprint;
        notify.sentAt = new Date().toISOString();
        notify.messageId = parsed.messageId || '';
        notify.chatId = parsed.chatId || '';
        notify.error = '';
        await touch();
      })
      .catch(async error => {
        notify.error = messageOf(error);
        await touch();
        console.warn(`[dsh-pr-tracker] feishu ${kind} notify failed:`, messageOf(error));
      })
      .finally(() => {
        notifyJobs.delete(jobKey);
      });
    notifyJobs.set(jobKey, job);
    return job;
  };
  const deliverFeishuCard = async (pr: Pr, kind: 'pipeline' | 'review', fingerprint: string, actionable: boolean, card: unknown): Promise<void> => {
    const notify = ensureNotify(pr)[kind];
    if (!actionable) {
      if (notify.fingerprint !== fingerprint || notify.error) {
        notify.fingerprint = fingerprint;
        notify.error = '';
        await touch();
      }
      return;
    }
    if (notify.fingerprint === fingerprint) return;
    if (notify.error && withinRetryWindow(notify.lastAttemptAt)) return;
    await sendFeishuCard(pr, kind, card, fingerprint);
  };
  const maybeNotifyPipeline = async (pr: Pr): Promise<void> => {
    if (!pr || !feishu.enabled || !feishu.notifyPipeline || pr.state !== 'open') return;
    const failed = (pr.pipeline?.status || pr.pipelineHint || 'none') === 'failed';
    await deliverFeishuCard(pr, 'pipeline', failed ? pipelineNotificationFingerprint(pr) : '', failed, failed ? buildPipelineFeishuCard(pr, { maxItems: feishu.maxItems }) : null);
  };
  const maybeNotifyReview = async (pr: Pr): Promise<void> => {
    if (!pr || !feishu.enabled || !feishu.notifyReview || pr.state !== 'open') return;
    if (isAiReviewPending(pr.comments || [])) return;
    const analysis = ensureAnalysis(pr);
    if (currentConfig.autoAnalysis && !isAnalysisCurrent(analysis, pr.comments || [])) return;
    const fingerprint = reviewNotificationFingerprint(pr),
      actionable = needsFixComments(pr).length > 0;
    await deliverFeishuCard(pr, 'review', fingerprint, actionable, actionable ? buildReviewFeishuCard(pr, { maxItems: feishu.maxItems }) : null);
  };
  const maybeNotifyMergeable = async (pr: Pr): Promise<void> => {
    if (!pr || !feishu.enabled || !feishu.notifyMergeable || !isPrMergeable(pr)) {
      resetMergeableReady(pr);
      return;
    }
    const key = String(pr.key || ''),
      notify = ensureNotify(pr).mergeable,
      fingerprint = mergeableNotificationFingerprint(pr);
    if (notify.fingerprint === fingerprint) {
      mergeableReady.delete(key);
      return;
    }
    const next = confirmMergeableReady(mergeableReady.get(key), String(pr.headSha || ''), Date.now());
    mergeableReady.set(key, next.confirmation);
    if (!next.ready) return;
    if (notify.error && withinRetryWindow(notify.lastAttemptAt)) return;
    await sendFeishuCard(pr, 'mergeable', buildMergeableFeishuCard(pr), fingerprint);
  };
  const refreshPr = async (pr: Pr): Promise<boolean> => {
    await ensurePrLocalPath(pr);
    const now = new Date().toISOString(),
      cwd = pr.repoPath || pr.cwd || undefined;
    const view = await runGitcode(['pr', 'view', String(pr.number), '-R', pr.repo, '--json'], cwd);
    pr.lastRefreshedAt = now;
    if (view.auth) {
      pr.error = AUTH_MESSAGE;
      state.authError = pr.error;
      resetMergeableReady(pr);
      return false;
    }
    if (view.status !== 0) {
      pr.error = cleanError(view) || 'gitcode pr view 执行失败';
      resetMergeableReady(pr);
      return false;
    }
    const parsed = parseJsonLoose(view.stdout);
    if (!parsed) {
      pr.error = '无法解析 gitcode pr view 的 JSON 输出';
      resetMergeableReady(pr);
      return false;
    }
    Object.assign(pr, normalizePr(extractPrObject(parsed), pr.repo, pr.number), { error: '' });
    if (pr.state === 'open') {
      delete pr.worktreesCleanedAt;
      pr.cleanupWarning = '';
    }
    if (pr.fix && pr.fix.baseCommit) pr.fix.stale = Boolean(pr.headSha && pr.fix.baseCommit !== pr.headSha);
    state.authError = '';
    const runsResult = await runGitcode(['actions', 'run', 'list', '-R', pr.repo, '--pr', String(pr.number), '--json'], cwd);
    if (runsResult.auth) {
      pr.pipeline = { ...(pr.pipeline || { runs: [], status: pr.pipelineHint || 'none' }), updatedAt: now, error: AUTH_MESSAGE };
      state.authError = pr.pipeline.error;
      return true;
    }
    if (runsResult.status !== 0) {
      pr.pipeline = { ...(pr.pipeline || { runs: [], status: pr.pipelineHint || 'none' }), updatedAt: now, error: cleanError(runsResult) || '获取流水线失败' };
      return true;
    }
    const runsParsed = parseJsonLoose(runsResult.stdout);
    const keys = ['id', 'runId', 'run_id', 'pipelineId', 'pipeline_id', 'workflowRunId', 'workflow_run_id', 'status', 'name'];
    const runsArray = findArrayWith(runsParsed, (item: any) => keys.some(key => key in item)) ?? [];
    const runs = runsArray.map((item: any) => normalizeRun(item, pr.repo));
    pr.pipeline = { runs, status: summarizePipelineForHead(runs, pr.headSha, pr.pipelineHint || ''), updatedAt: now, error: '' };
    void maybeNotifyPipeline(pr).catch(error => console.warn('[dsh-pr-tracker] pipeline notification failed:', messageOf(error)));
    return true;
  };
  const cleanupClosedPr = async (pr: Pr): Promise<void> => {
    if (analysisJobs.has(pr.key)) return;
    if (await cleanupClosedWorktrees(pr, { deleteFixBranchOnMerge: currentConfig.deleteFixBranchOnMerge })) await touch();
  };
  let orphanSweep: Promise<void> | null = null;
  const sweepOrphanWorktrees = (): Promise<void> =>
    orphanSweep ||
    (orphanSweep = (async () => {
      const roots = new Set<string>();
      for (const pr of state.prs) {
        if (pr.workspaceDir) roots.add(path.resolve(pr.workspaceDir));
        if (pr.repoPath) roots.add(path.dirname(path.resolve(pr.repoPath)));
      }
      if (currentConfig.localRepoRoot) roots.add(path.resolve(currentConfig.localRepoRoot));
      try {
        for (const workspace of ctx.workspaceRegistry?.list?.() ?? []) if (workspace?.path) roots.add(path.resolve(String(workspace.path)));
      } catch {
        /* workspace registry is optional for the sweep */
      }
      const inUse = new Set<string>();
      for (const pr of state.prs) for (const dir of [pr.analysis?.worktreeDir, pr.fix?.worktreeDir]) if (dir) inUse.add(fsPathKey(dir));
      for (const root of roots) {
        const worktreesRoot = path.join(root, '.worktrees');
        let entries;
        try {
          entries = await fsp.readdir(worktreesRoot, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          const match = /^(.+)-pr(\d+)-(analysis|fix)$/.exec(entry.name);
          if (!entry.isDirectory() || !match) continue;
          const dir = path.join(worktreesRoot, entry.name),
            dirKey = fsPathKey(dir);
          if (inUse.has(dirKey)) continue;
          try {
            const common = await gitRun(dir, ['rev-parse', '--git-common-dir']);
            if (!common.ok) continue;
            const commonDir = path.resolve(dir, common.stdout.trim());
            if (path.basename(commonDir) !== '.git' || !(await pathExists(commonDir))) continue;
            const repoPath = path.dirname(commonDir),
              existing = (await listGitWorktrees(repoPath)).find(item => sameFsPath(item.path, dir));
            if (!existing) continue;
            if (match[3] === 'analysis') {
              if (!existing.detached) continue;
              await cleanupAnalysisWorktree(repoPath, dir);
            } else {
              if (!existing.branch || existing.branch !== `pr-fix-${match[1]}-${match[2]}`) continue;
              const result = await cleanupFixWorktree(repoPath, { worktreeDir: dir, branch: existing.branch });
              if (result.warning) console.warn(`[dsh-pr-tracker] orphan fix worktree: ${result.warning}`);
            }
          } catch (error) {
            console.warn(`[dsh-pr-tracker] orphan worktree cleanup skipped (${dir}):`, messageOf(error));
          }
        }
      }
    })());
  const pullComments = async (pr: Pr): Promise<boolean> => {
    await ensurePrLocalPath(pr);
    const now = new Date().toISOString(),
      cwd = pr.repoPath || pr.cwd || undefined;
    const result = await runGitcode(['pr', 'comments', String(pr.number), '-R', pr.repo, '--json', '--limit', '500'], cwd);
    pr.commentsPulledAt = now;
    if (result.auth) {
      pr.commentsError = AUTH_MESSAGE;
      state.authError = pr.commentsError;
      resetMergeableReady(pr);
      return false;
    }
    if (result.status !== 0) {
      pr.commentsError = cleanError(result) || '获取检视意见失败';
      resetMergeableReady(pr);
      return false;
    }
    const parsed = parseJsonLoose(result.stdout);
    if (!parsed) {
      pr.commentsError = '无法解析 gitcode pr comments 的 JSON 输出';
      resetMergeableReady(pr);
      return false;
    }
    const array = findArrayWith(parsed, (item: any) => ['body', 'content', 'note', 'text', 'message', 'comment'].some(key => key in item)) ?? [];
    const incoming = array.map((raw: any, index: number) => normalizeComment(raw, pr.repo, pr.number, index));
    const existing = new Map((pr.comments || []).map((comment: any) => [comment.id, comment]));
    pr.comments = incoming.map((comment: any) => {
      const old: any = existing.get(comment.id);
      if (!old) return { ...comment, isNew: comment.isReview };
      const manual = old.manualDecision === true,
        decision = comment.resolved
          ? 'ignored'
          : manual
            ? old.decision === 'needs-fix'
              ? 'needs-fix'
              : 'ignored'
            : old.decision === 'needs-fix' && comment.decision === 'needs-fix'
              ? 'needs-fix'
              : 'ignored';
      return { ...comment, manualDecision: Boolean(old.manualDecision), decision, isNew: old.body === comment.body ? Boolean(old.isNew) : comment.isReview };
    });
    const needsFileLinks = incoming.some((comment: any) => comment.isAi && comment.isReview && (comment.line !== '' || comment.path));
    const changedFiles = needsFileLinks ? await fetchPrFiles(pr, cwd) : [];
    attachFileLinks(pr.comments, changedFiles, { repo: pr.repo, headSha: pr.headSha, number: pr.number });
    pr.commentsError = '';
    const analysis = pr.analysis;
    if (analysis && isAnalysisCurrent(analysis, pr.comments)) syncAnalysisDecisions(pr.comments, analysis.items);
    maybeStartAnalysis(pr);
    void maybeNotifyReview(pr).catch(error => console.warn('[dsh-pr-tracker] review notification failed:', messageOf(error)));
    void maybeNotifyMergeable(pr).catch(error => console.warn('[dsh-pr-tracker] mergeable notification failed:', messageOf(error)));
    return true;
  };
  const maybeStartAnalysis = (pr: Pr, options: any = {}): void => {
    if ((!currentConfig.autoAnalysis && !options.force) || !pr || (pr.state !== 'open' && !options.force)) return;
    const analysis = ensureAnalysis(pr),
      fingerprint = analysisFingerprint(pr.comments);
    if (!options.force) {
      if (analysis.status === 'running') return;
      if (analysis.fingerprint === fingerprint && (analysis.status === 'done' || analysis.status === 'error')) return;
      if (!(pr.comments || []).some((comment: any) => comment && isReviewComment(comment) && !comment.resolved)) {
        Object.assign(analysis, { status: 'done', fingerprint, summary: '', items: [], startedAt: '', finishedAt: new Date().toISOString(), error: '' });
        void persist();
        return;
      }
      // Automatic analysis is lifetime-limited to one attempt per PR; manual re-analysis below is not limited.
      if (analysis.autoAnalyzed) return;
    }
    if (analysisJobs.has(pr.key)) return;
    if (!options.force) analysis.autoAnalyzed = true;
    const cwd = pr.repoPath || pr.cwd || '';
    if (!cwd) {
      Object.assign(analysis, { status: 'error', fingerprint, error: '该 PR 未找到本地代码目录，请检查列表页“配置”中的本地仓库根目录和目录模板', finishedAt: new Date().toISOString() });
      void persist();
      return;
    }
    Object.assign(analysis, { status: 'running', fingerprint, summary: '', items: [], startedAt: new Date().toISOString(), finishedAt: '', error: '' });
    void touch();
    const job = analysisChain
      .then(() => runAnalysis(pr, fingerprint))
      .catch(error => console.warn('[dsh-pr-tracker] analysis failed:', messageOf(error)))
      .finally(() => {
        analysisJobs.delete(pr.key);
      });
    analysisJobs.set(pr.key, job);
    analysisChain = job.catch(() => {});
  };
  const archiveAnalysisSession = async (sessionId: string): Promise<void> => {
    if (!sessionId) return;
    try {
      if (typeof ctx.workspaceRegistry?.archiveSession === 'function') await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
    } catch (error) {
      console.warn('[dsh-pr-tracker] archive analysis session failed:', messageOf(error));
    }
  };
  const runAnalysis = async (pr: Pr, fingerprint: string): Promise<void> => {
    const analysis = ensureAnalysis(pr),
      comments = (pr.comments || []).filter((comment: any) => comment && isReviewComment(comment) && !comment.resolved);
    const previousSessionId = analysis.sessionId;
    Object.assign(analysis, { status: 'running', fingerprint, summary: '', items: [], sessionId: '', startedAt: new Date().toISOString(), finishedAt: '', error: '' });
    await touch();
    if (previousSessionId) await archiveAnalysisSession(previousSessionId);
    if (comments.length === 0) {
      analysis.status = 'done';
      analysis.finishedAt = new Date().toISOString();
      await persist();
      return;
    }
    const repoPath = pr.repoPath || pr.cwd || '';
    if (!repoPath) throw new Error('该 PR 缺少本地工作目录信息，无法检出源分支');
    let sessionId = '';
    try {
      const workspace = await ensureWorkspaceForRepo(pr, repoPath);
      pr.workspaceDir = workspace.path;
      const worktree = await prepareAnalysisWorktree(pr, repoPath, workspace.path);
      Object.assign(analysis, { worktreeDir: worktree.dir, sourceCommit: worktree.commit, usedLatest: Boolean(worktree.usedLatest) });
      await touch();
      const created = await createAgentSession(pr, workspace);
      sessionId = created.sessionId;
      analysis.sessionId = sessionId;
      await persist();
      await applyAnalysisModel(sessionId);
      const prompt = buildAnalysisPrompt({ pr, comments, repoPath: worktree.dir, cwd: workspace.path, workspaceDir: workspace.path, analysisWorktreeDir: worktree.dir, sourceCommit: worktree.commit });
      await ctx.sessionController.prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, AbortSignal.timeout(30000));
      const deadline = Date.now() + currentConfig.analysisTimeoutSeconds * 1000;
      let raw: any = null,
        lastText = '',
        lastReason = '';
      while (Date.now() < deadline) {
        const remaining = Math.max(1000, deadline - Date.now()),
          waited = await ctx.sessionController.wait({ sessionId, timeoutMs: Math.min(remaining, 15000), maxMessages: 100 }, AbortSignal.timeout(Math.min(remaining, 15000) + 5000));
        lastReason = waited?.reason || '';
        const pending = Array.isArray(waited?.state?.pendingInput) ? waited.state.pendingInput : [];
        if (pending.length > 0 || lastReason === 'input-required') throw new Error(`分析会话需要人工审批/输入（${pending.join('/') || 'input-required'}），已终止`);
        raw = extractAnalysisFromRecords(waited?.output?.records);
        if (raw) break;
        const text = assistantTextFromRecords(waited?.output?.records);
        if (text) lastText = text;
        if (lastReason === 'idle') throw new Error(text ? `Agent 未返回有效 JSON：${text.slice(0, 300)}` : 'Agent 未返回有效分析结果');
        await sleep(400);
      }
      if (!raw) {
        if (lastText) throw new Error(`Agent 未返回有效 JSON：${lastText.slice(0, 300)}`);
        throw new Error(lastReason === 'timeout' || !lastReason ? '分析超时，未收到有效结果' : 'Agent 未返回有效分析结果');
      }
      const normalized = normalizeAnalysis(raw, pr.comments);
      Object.assign(analysis, { summary: normalized.summary, items: normalized.items, status: 'done', finishedAt: new Date().toISOString(), error: '' });
      syncAnalysisDecisions(pr.comments, normalized.items);
      await touch();
    } catch (error) {
      analysis.status = 'error';
      analysis.error = messageOf(error);
      analysis.finishedAt = new Date().toISOString();
      state.updatedAt = new Date().toISOString();
      try {
        if (sessionId) await ctx.sessionController.cancel({ sessionId });
      } catch {
        /* ignore cancel failure */
      }
      await persist();
    } finally {
      void maybeNotifyReview(pr).catch(error => console.warn('[dsh-pr-tracker] review notification failed:', messageOf(error)));
    }
  };
  const discoverNewPrs = async (): Promise<void> => {
    const repos = await listDiscoveryRepos();
    discovery.repos = repos;
    discovery.errors = [];
    discovery.updatedAt = new Date().toISOString();
    if (repos.length === 0) return;
    if (!gitCodeLogin) {
      const auth = await runGitcode(['auth', 'status']);
      gitCodeLogin = parseGitCodeLogin(`${auth.stdout}\n${auth.stderr}`);
      if (!gitCodeLogin) {
        discovery.errors.push(cleanError(auth) || '无法识别 gitcode 登录用户');
        return;
      }
    }
    const knownKeys = new Set(state.prs.map(pr => pr.key)),
      discovered: string[] = [];
    for (const repo of repos) {
      const result = await runGitcode(['pr', 'list', '-R', repo, '--state', 'open', '--sort', 'created', '--direction', 'desc', '--limit', '30', '--json']);
      if (result.status !== 0) {
        const error = cleanError(result);
        discovery.errors.push(`${repo}: ${error}`);
        console.warn(`[dsh-pr-tracker] discover PRs failed for ${repo}:`, error);
        continue;
      }
      for (const create of extractOwnedOpenPrs(result.stdout, repo, gitCodeLogin, knownKeys)) {
        const now = new Date().toISOString(),
          repoPath = await resolveRepoPath(create, currentConfig.localRepoRoot);
        state.prs.push(createPrRecord(create, { createdAt: create.createdAt || now, recordedAt: now, cwd: repoPath || currentConfig.localRepoRoot, repoPath }, now));
        knownKeys.add(create.key);
        discovered.push(create.key);
      }
    }
    if (discovered.length > 0) {
      await touch();
      console.log(`[dsh-pr-tracker] discovered new PRs: ${discovered.join(', ')}`);
    }
  };
  const refreshAll = (force = false): Promise<void> =>
    refreshing ||
    (refreshing = (async () => {
      await ensureLoaded();
      if (isConfigured()) await discoverNewPrs();
      for (const pr of [...state.prs]) {
        const closed = pr.state === 'merged' || pr.state === 'closed';
        if (!closed || force) {
          if (await refreshPr(pr)) await pullComments(pr);
        }
        const retryMergedBranch = pr.state === 'merged' && Boolean(pr.fix?.branch) && currentConfig.deleteFixBranchOnMerge !== false;
        if ((pr.state === 'merged' || pr.state === 'closed') && (pr.analysis?.worktreeDir || pr.fix?.worktreeDir || pr.fix?.branch) && (force || !pr.worktreesCleanedAt || retryMergedBranch)) await cleanupClosedPr(pr);
        await persist();
      }
      await touch();
    })().finally(() => {
      refreshing = null;
    }));
  const pollOnce = async (): Promise<void> => {
    try {
      await ensureLoaded();
      await sweepOrphanWorktrees();
      if (isConfigured() && isWithinPollWindow(new Date(), currentConfig.pollWindowStart, currentConfig.pollWindowEnd)) await refreshAll(false);
    } catch (error) {
      console.warn('[dsh-pr-tracker] poll failed:', messageOf(error));
    }
  };
  const snapshotState = () => ({
    prs: [...state.prs]
      .sort((a, b) => {
        const ta = Date.parse(a.createdAt || a.recordedAt || '') || 0,
          tb = Date.parse(b.createdAt || b.recordedAt || '') || 0;
        return tb !== ta ? tb - ta : String(b.recordedAt || '').localeCompare(String(a.recordedAt || ''));
      })
      .map(summarizePr),
    authError: state.authError || '',
    updatedAt: state.updatedAt || '',
    pollIntervalSeconds: currentConfig.pollIntervalSeconds,
    configured: isConfigured(),
    config: publicConfig(),
    discovery: { repos: [...discovery.repos], errors: [...discovery.errors], updatedAt: discovery.updatedAt }
  });
  const validateConfigInput = async (body: any): Promise<any> => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('配置参数格式错误');
    const next: any = {};
    if ('localRepoRoot' in body) {
      const root = typeof body.localRepoRoot === 'string' ? body.localRepoRoot.trim() : '';
      if (root && (!path.isAbsolute(root) || !(await isDirectory(root)))) throw new Error(root && path.isAbsolute(root) ? `本地仓库根目录不存在或不是目录：${root}` : '本地仓库根目录必须是绝对路径');
      next.localRepoRoot = root;
    }
    if ('localPathTemplates' in body) {
      const templates = templateListField.parse(body.localPathTemplates);
      if (templates.length === 0) throw new Error('至少需要一个目录模板');
      for (const template of templates) {
        const check = validatePathTemplate(template),
          baseForCheck = next.localRepoRoot || currentConfig.localRepoRoot || path.resolve('__dsh_pr_base__');
        if (!check.valid) throw new Error(`${check.error}：${template}`);
        const candidate = path.resolve(expandPathTemplate(template, { baseDir: baseForCheck, owner: 'owner', repoName: 'repo' }));
        if (!isPathWithin(path.resolve(baseForCheck), candidate) || sameFsPath(baseForCheck, candidate)) throw new Error(`目录模板必须指向本地仓库根目录下的子目录：${template}`);
      }
      next.localPathTemplates = templates;
    }
    if ('pollIntervalSeconds' in body) {
      const value = Number(body.pollIntervalSeconds);
      if (!Number.isFinite(value) || value < 10 || value > 3600) throw new Error('轮询间隔必须在 10 到 3600 秒之间');
      next.pollIntervalSeconds = Math.round(value);
    }
    if ('pollWindowStart' in body) {
      if (!isPollWindowTime(body.pollWindowStart)) throw new Error('轮询开始时间格式必须为 HH:mm（例如 08:00）');
      next.pollWindowStart = body.pollWindowStart;
    }
    if ('pollWindowEnd' in body) {
      if (!isPollWindowTime(body.pollWindowEnd)) throw new Error('轮询结束时间格式必须为 HH:mm（例如 23:59）');
      next.pollWindowEnd = body.pollWindowEnd;
    }
    if (('pollWindowStart' in body || 'pollWindowEnd' in body) && (next.pollWindowStart ?? currentConfig.pollWindowStart) === (next.pollWindowEnd ?? currentConfig.pollWindowEnd))
      throw new Error('轮询开始时间和结束时间不能相同');
    if ('autoAnalysis' in body) next.autoAnalysis = toBoolean(body.autoAnalysis);
    if ('deleteFixBranchOnMerge' in body) next.deleteFixBranchOnMerge = toBoolean(body.deleteFixBranchOnMerge);
    if ('analysisTimeoutSeconds' in body) {
      const value = Number(body.analysisTimeoutSeconds);
      if (!Number.isFinite(value) || value < 30 || value > 3600) throw new Error('分析超时必须在 30 到 3600 秒之间');
      next.analysisTimeoutSeconds = Math.round(value);
    }
    if ('analysisModel' in body) {
      const rawModel = body.analysisModel,
        emptyModel = rawModel === null || rawModel === undefined || (typeof rawModel === 'string' && rawModel.trim() === ''),
        model = normalizeAnalysisModel(rawModel);
      if (!emptyModel && !model) throw new Error('分析模型配置无效，应为 provider/model');
      if (model && ctx.llm && typeof ctx.llm.resolveCallConfig === 'function') {
        try {
          await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model });
        } catch (error) {
          throw new Error(`分析模型不可用：${messageOf(error)}`);
        }
      }
      next.analysisModel = model;
    }
    if ('installDependencies' in body) {
      const value = String(body.installDependencies || '').trim();
      if (!(INSTALL_MODES as readonly string[]).includes(value)) throw new Error('依赖安装策略必须是 on-demand、before-fix 或 never');
      next.installDependencies = value;
    }
    return next;
  };
  const ensureWorkspaceForRepo = async (pr: Pr | null, repoPath: string): Promise<{ id: string; path: string }> => {
    const target = path.resolve(String(repoPath)),
      registry = ctx.workspaceRegistry;
    const pickDeepest = (workspaces: any): any =>
      (Array.isArray(workspaces) ? workspaces : [])
        .filter((workspace: any) => workspace && workspace.id != null && workspace.path && isPathWithin(path.resolve(String(workspace.path)), target))
        .sort((a: any, b: any) => path.resolve(String(b.path)).length - path.resolve(String(a.path)).length)[0] || null;
    try {
      if (registry && typeof registry.resolveByPath === 'function') {
        const resolved = await registry.resolveByPath(target);
        if (resolved?.id != null) return { id: String(resolved.id), path: path.resolve(String(resolved.path || target)) };
      }
      if (registry && typeof registry.list === 'function') {
        const best = pickDeepest(registry.list() || []);
        if (best) return { id: String(best.id), path: path.resolve(String(best.path)) };
      }
    } catch {
      /* fall through to creating a workspace */
    }
    const localRoot = currentConfig.localRepoRoot ? path.resolve(currentConfig.localRepoRoot) : '',
      prCwd = pr?.cwd && path.isAbsolute(String(pr.cwd)) ? path.resolve(String(pr.cwd)) : '';
    const createPath =
      localRoot && isPathWithin(localRoot, target) && !sameFsPath(localRoot, target) ? localRoot : prCwd && isPathWithin(prCwd, target) && !sameFsPath(prCwd, target) ? prCwd : path.dirname(target);
    if (registry && typeof registry.create === 'function') {
      try {
        const created = await registry.create(createPath);
        let wsPath = created?.path ? path.resolve(String(created.path)) : createPath,
          wsId = created?.id != null ? String(created.id) : '';
        if (!wsId && typeof registry.list === 'function') {
          const found = pickDeepest(registry.list() || []);
          if (found) {
            wsId = String(found.id);
            wsPath = path.resolve(String(found.path));
          }
        }
        return { id: wsId, path: wsPath };
      } catch (error) {
        console.warn('[dsh-pr-tracker] create workspace failed:', messageOf(error));
      }
    }
    return { id: '', path: createPath };
  };
  const sessionExists = async (sessionId: string): Promise<boolean> => {
    if (!sessionId) return false;
    if (typeof ctx.sessionController?.list !== 'function') return true;
    try {
      return (await listSessions()).some((item: any) => item?.sessionId === sessionId || item?.id === sessionId);
    } catch {
      return true;
    }
  };
  const startFixSession = async (pr: Pr, promptText: string, workspace: { id?: string; path: string }): Promise<any> => {
    const analysis = ensureAnalysis(pr),
      fix = ensureFix(pr);
    let sessionId = '',
      reusedSession = false;
    for (const candidate of [analysis.sessionId, fix.sessionId]) {
      if (candidate && (await sessionExists(candidate))) {
        sessionId = candidate;
        reusedSession = true;
        break;
      }
    }
    if (!sessionId) {
      try {
        sessionId = (await createAgentSession(pr, workspace)).sessionId;
      } catch (error) {
        return { ok: false, error: `创建本地会话失败：${messageOf(error)}` };
      }
    }
    fix.sessionId = sessionId;
    try {
      await ctx.sessionController.prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] }, AbortSignal.timeout(30000));
      return { ok: true, sessionId, reusedSession };
    } catch (error) {
      return { ok: false, sessionId, reusedSession, error: `会话已创建但发送修复指令失败：${messageOf(error)}` };
    }
  };
  const createAgentSession = async (pr: Pr, workspace: { id?: string; path?: string }): Promise<{ sessionId: string; workspaceId: string; workspaceDir: string }> => {
    const rawPath = workspace?.path || pr.workspaceDir || pr.cwd || pr.repoPath || '';
    if (!rawPath) throw new Error('缺少会话工作目录');
    const wsPath = path.resolve(String(rawPath)),
      workspaceId = workspace?.id != null ? String(workspace.id) : '',
      request = workspaceId ? { workspaceId } : { cwd: wsPath };
    let created: any;
    try {
      created = await ctx.sessionController.create(request);
    } catch (error) {
      if (workspaceId) created = await ctx.sessionController.create({ cwd: wsPath });
      else throw error;
    }
    const sessionId = String(created?.sessionId ?? created?.id ?? '');
    if (!sessionId) throw new Error('sessionController.create 未返回 sessionId');
    return { sessionId, workspaceId, workspaceDir: wsPath };
  };
  const applyAnalysisModel = async (sessionId: string): Promise<void> => {
    const model = currentConfig.analysisModel;
    if (!model) return;
    if (ctx.llm && typeof ctx.llm.resolveCallConfig === 'function') await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model });
    const agent = ctx.agents?.get?.(sessionId);
    if (!agent || !agent.model || typeof agent.model.select !== 'function') throw new Error('无法获取分析会话的模型选择接口');
    agent.model.select({ provider: model.provider, model: model.model });
  };
  const handleApi = async (req: any, res: any): Promise<void> => {
    const send = (status: number, payload: any): void => {
      try {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(payload));
      } catch {
        /* response already closed */
      }
    };
    try {
      await ensureLoaded();
      const url = new URL(req.url || '/', 'http://localhost');
      const route = url.pathname.startsWith(API_PATH) ? url.pathname.slice(API_PATH.length) || '/' : '';
      if (req.method === 'GET' && route === '/state') return send(200, { ok: true, state: snapshotState() });
      if (req.method === 'GET' && route === '/config') return send(200, { ok: true, config: publicConfig() });
      if (req.method === 'GET' && route === '/pr') {
        const key = url.searchParams.get('key') || '',
          pr = state.prs.find(item => item.key === key);
        if (!pr) return send(404, { ok: false, error: '未找到该 PR' });
        let changed = false;
        for (const comment of pr.comments || [])
          if (comment.isNew) {
            comment.isNew = false;
            changed = true;
          }
        if (changed) await persist();
        return send(200, { ok: true, pr: detailPr(pr) });
      }
      if (req.method !== 'POST') return send(404, { ok: false, error: 'Not found' });
      const body = await readBody(req),
        key = typeof body?.key === 'string' ? body.key : '';
      if (route === '/config') {
        const next = await validateConfigInput(body),
          merged = normalizeRuntimeConfig({ ...publicConfig(), ...next }, currentConfig);
        await fsp.mkdir(DATA_DIR, { recursive: true });
        await fsp.writeFile(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
        applyRuntimeConfig(merged);
        for (const pr of state.prs) await ensurePrLocalPath(pr);
        await touch();
        if (isConfigured()) void pollOnce();
        return send(200, { ok: true, config: publicConfig(), state: snapshotState() });
      }
      if (!isConfigured()) return send(409, { ok: false, error: '请先点击列表页“配置”，设置本地仓库根目录后再使用插件' });
      const findPr = () => state.prs.find(item => item.key === key);
      if (route === '/add') {
        const ref = parsePrRef(body?.input);
        if (!ref) return send(400, { ok: false, error: '请输入 GitCode PR 链接，例如 https://gitcode.com/owner/repo/pull/123，或 owner/repo#123' });
        const existing = state.prs.find(item => item.key === ref.key);
        if (existing) return send(200, { ok: true, existing: true, pr: detailPr(existing), state: snapshotState() });
        const now = new Date().toISOString(),
          repoPath = await resolveRepoPath(ref, '');
        const pr = createPrRecord(ref, { title: `PR #${ref.number}`, state: 'unknown', author: '', cwd: repoPath, repoPath, createdAt: now }, now);
        state.prs.push(pr);
        if (!(await refreshPr(pr))) {
          const index = state.prs.indexOf(pr);
          if (index >= 0) state.prs.splice(index, 1);
          await touch();
          return send(502, { ok: false, error: pr.error || '无法获取 PR 信息，请检查链接和 gitcode 登录状态', state: snapshotState() });
        }
        await pullComments(pr);
        await touch();
        return send(200, { ok: true, pr: detailPr(pr), state: snapshotState(), warning: pr.commentsError || pr.pipeline?.error || '' });
      }
      if (route === '/refresh' || route === '/pull') {
        if (route === '/refresh' && !key) {
          await refreshAll(true);
          return send(200, { ok: true, state: snapshotState() });
        }
        const pr = findPr();
        if (!pr) return send(404, { ok: false, error: '未找到该 PR' });
        const ok = route === '/pull' ? await pullComments(pr) : (await refreshPr(pr)) && (await pullComments(pr));
        await touch();
        if (route === '/pull') return send(ok ? 200 : 502, { ok, error: ok ? undefined : pr.commentsError || '获取检视意见失败', pr: detailPr(pr), state: snapshotState() });
        return send(200, { ok: true, pr: detailPr(pr), state: snapshotState(), warning: pr.error || pr.commentsError || pr.pipeline?.error || '' });
      }
      if (route === '/decision') {
        const pr = findPr(),
          comment = pr?.comments?.find((item: any) => item.id === String(body?.commentId));
        if (!pr || !comment) return send(404, { ok: false, error: '未找到该检视意见' });
        comment.decision = body?.decision === 'needs-fix' && !comment.resolved ? 'needs-fix' : 'ignored';
        comment.manualDecision = true;
        // Manual decisions update local state only (no Feishu send) and advance the read fingerprint so the next poll does not catch up.
        ensureNotify(pr).review.fingerprint = reviewNotificationFingerprint(pr);
        await touch();
        return send(200, { ok: true, pr: detailPr(pr), state: snapshotState() });
      }
      if (route === '/analyze') {
        const pr = findPr();
        if (!pr) return send(404, { ok: false, error: '未找到该 PR' });
        await ensurePrLocalPath(pr);
        maybeStartAnalysis(pr, { force: true });
        return send(200, { ok: true, pr: detailPr(pr), state: snapshotState() });
      }
      if (route === '/delete-local') {
        const pr = findPr(),
          kind = body?.kind === 'analysis' || body?.kind === 'fix' ? body.kind : null;
        if (!pr) return send(404, { ok: false, error: '未找到该 PR' });
        if (!kind) return send(400, { ok: false, error: '删除类型必须是 analysis 或 fix' });
        const before = JSON.stringify(pr),
          result = await deleteLocalResources(pr, kind, { force: Boolean(body?.force) });
        if (JSON.stringify(pr) !== before) await touch();
        const status = result.ok ? 200 : result.requiresConfirmation ? 409 : result.error?.includes('仍在运行') ? 409 : 400;
        return send(status, { ...result, pr: detailPr(pr), state: snapshotState() });
      }
      if (route === '/delete') {
        const index = state.prs.findIndex(item => item.key === key);
        if (index < 0) return send(404, { ok: false, error: '未找到该 PR' });
        const [removed] = state.prs.splice(index, 1),
          warnings: string[] = [];
        mergeableReady.delete(key);
        if (removed?.repoPath) {
          try {
            const fix = normalizeFix(removed.fix);
            if (fix.worktreeDir) {
              const result = await cleanupFixWorktree(removed.repoPath, fix);
              if (result.warning) warnings.push(result.warning);
              if (result.kept && !result.warning) warnings.push(`修复工作区已保留：${fix.worktreeDir}`);
            }
            const analysisDir = removed.analysis?.worktreeDir || '';
            if (analysisDir) {
              try {
                await cleanupAnalysisWorktree(removed.repoPath, analysisDir);
              } catch (error) {
                warnings.push(`清理分析工作区失败：${messageOf(error)}`);
              }
            }
          } catch (error) {
            warnings.push(`清理 worktree 失败：${messageOf(error)}`);
          }
        }
        await touch();
        return send(200, { ok: true, state: snapshotState(), warnings });
      }
      if (route === '/fix') {
        const pr = findPr();
        if (!pr) return send(404, { ok: false, error: '未找到该 PR' });
        await ensurePrLocalPath(pr);
        const requestedIds = Array.isArray(body?.commentIds) ? body.commentIds.map(String) : [];
        const selected = (pr.comments || []).filter((comment: any) => comment.isAi && comment.decision === 'needs-fix' && (requestedIds.length === 0 || requestedIds.includes(comment.id)));
        if (selected.length === 0) return send(400, { ok: false, error: '没有标记为需修改的 AI 检视意见' });
        const repoPath = pr.repoPath || pr.cwd || '';
        if (!repoPath) return send(400, { ok: false, error: '该 PR 未找到本地代码目录，请检查列表页“配置”中的本地仓库根目录和目录模板' });
        const analysis = ensureAnalysis(pr);
        if (analysis.status === 'running' || analysisJobs.has(pr.key)) return send(409, { ok: false, error: '该 PR 的分析正在进行，请等待分析完成后修复' });
        let workspace: { id: string; path: string }, fixInfo: any;
        try {
          workspace = await ensureWorkspaceForRepo(pr, repoPath);
          pr.workspaceDir = workspace.path;
          fixInfo = await prepareFixWorktree(pr, repoPath, workspace.path);
        } catch (error) {
          return send(500, { ok: false, error: messageOf(error) });
        }
        const previousFix = normalizeFix(pr.fix);
        const fix = normalizeFix({
          ...previousFix,
          worktreeDir: fixInfo.dir,
          branch: fixInfo.branch || previousFix.branch,
          sourceBranch: pr.branch || previousFix.sourceBranch,
          sourceRepo: pr.headRepo || pr.repo || previousFix.sourceRepo,
          remote: fixInfo.remote || previousFix.remote,
          baseCommit: fixInfo.commit || previousFix.baseCommit,
          branchBase: fixInfo.newBranch ? fixInfo.commit : previousFix.branchBase || '',
          stale: Boolean(fixInfo.stale),
          dirty: Boolean(fixInfo.dirty),
          reusedWorktree: Boolean(fixInfo.reused),
          usedLatest: Boolean(fixInfo.usedLatest),
          installMode: currentConfig.installDependencies,
          installError: '',
          startedAt: new Date().toISOString()
        });
        pr.fix = fix;
        await touch();
        if (currentConfig.installDependencies === 'before-fix') {
          try {
            const install = await installWorktreeDependencies(fixInfo.dir);
            fix.installCommand = install.command || '';
            fix.installError = '';
          } catch (error) {
            fix.installError = messageOf(error);
            await touch();
            return send(500, { ok: false, error: fix.installError, pr: detailPr(pr), state: snapshotState() });
          }
        }
        const prompt = buildFixPrompt({
          pr,
          comments: selected,
          cwd: workspace.path,
          repoPath,
          workspaceDir: workspace.path,
          fixWorktreeDir: fix.worktreeDir,
          localBranch: fix.branch,
          sourceRepo: fix.sourceRepo,
          sourceBranch: fix.sourceBranch,
          headCommit: fix.baseCommit,
          installDependencies: currentConfig.installDependencies
        });
        const result = await startFixSession(pr, prompt, workspace);
        if (result.sessionId) fix.sessionId = result.sessionId;
        pr.fix = fix;
        await touch();
        if (!result.ok) return send(500, { ok: false, error: result.error, sessionId: result.sessionId || undefined, pr: detailPr(pr), state: snapshotState() });
        return send(200, {
          ok: true,
          sessionId: result.sessionId,
          reusedSession: Boolean(result.reusedSession),
          workspaceDir: workspace.path,
          fix: { ...fix },
          pr: detailPr(pr),
          state: snapshotState()
        });
      }
      return send(404, { ok: false, error: 'Not found' });
    } catch (error) {
      send(500, { ok: false, error: messageOf(error) });
    }
  };
  const pendingSessionCalls = new Map<string, Map<string, any>>(),
    handledCreationCalls = new Set<string>();
  const logListener = (stage: string, details: any = {}): void => {
    const entry = JSON.stringify({ time: new Date().toISOString(), stage, ...details });
    void fsp
      .mkdir(DATA_DIR, { recursive: true })
      .then(() => fsp.appendFile(path.join(DATA_DIR, 'listener.jsonl'), `${entry}\n`, 'utf8'))
      .catch(error => console.warn('[dsh-pr-tracker] listener diagnostic failed:', messageOf(error)));
  };
  const recordObservedToolResult = async (sessionId: string, observed: any, source: string): Promise<void> => {
    let handledKey = '';
    try {
      if (!observed || observed.isError || !observed.command || !/\bpr\s+create\b/i.test(observed.command)) return;
      const ids = { source, sessionId: String(sessionId || ''), callId: observed.callId || '' };
      logListener('received', { ...ids, tool: observed.name || '' });
      const creates = extractPrCreates(observed.command, observed.output);
      logListener('parsed', { ...ids, keys: creates.map((item: any) => item.key) });
      if (creates.length === 0) return;
      if (sessionId && observed.callId) {
        handledKey = `${sessionId}:${observed.callId}`;
        if (handledCreationCalls.has(handledKey)) {
          logListener('deduplicated', ids);
          return;
        }
        handledCreationCalls.add(handledKey);
        if (handledCreationCalls.size > 500) handledCreationCalls.clear();
      }
      await ensureLoaded();
      if (!isConfigured()) {
        logListener('skipped-unconfigured', ids);
        return;
      }
      const args = asRecord(observed.args),
        workdir = typeof args.workdir === 'string' ? args.workdir : typeof args.cwd === 'string' ? args.cwd : '';
      const base = await sessionCwd(sessionId),
        resolved = workdir ? (path.isAbsolute(workdir) ? workdir : base ? path.resolve(base, workdir) : '') : '';
      let cwd = resolved || base;
      const now = new Date().toISOString();
      let changed = false;
      for (const create of creates) {
        let pr = state.prs.find(item => item.key === create.key);
        if (!pr) {
          const repoPath = await resolveRepoPath(create, cwd);
          pr = createPrRecord(create, { title: create.title || `PR #${create.number}`, state: 'open', author: '', cwd, repoPath, createdAt: now, recordedAt: now }, now);
          state.prs.push(pr);
          changed = true;
        } else {
          if (!pr.cwd && cwd) {
            pr.cwd = cwd;
            changed = true;
          }
          if (!pr.repoPath) {
            const repoPath = await resolveRepoPath(create, pr.cwd || cwd);
            if (repoPath) {
              pr.repoPath = repoPath;
              changed = true;
            }
          }
          if (create.title && !pr.title) {
            pr.title = create.title;
            changed = true;
          }
        }
      }
      if (changed) {
        state.updatedAt = now;
        await persist();
        logListener('recorded', { ...ids, keys: creates.map((item: any) => item.key) });
        setTimeout(() => {
          void refreshAll(true).catch(() => {});
        }, 1200);
      }
    } catch (error) {
      if (handledKey) handledCreationCalls.delete(handledKey);
      logListener('error', { source, sessionId: String(sessionId || ''), callId: observed?.callId || '', error: messageOf(error) });
      console.warn('[dsh-pr-tracker] handle tool result failed:', messageOf(error));
    }
  };
  const onToolResult = async (exec: any, result: any): Promise<void> => {
    if (!result || result.isError) return;
    const args = typeof exec?.arguments === 'string' ? parseJsonLoose(exec.arguments) : exec?.arguments;
    const command = typeof args === 'string' ? args : typeof args?.command === 'string' ? args.command : typeof args?.cmd === 'string' ? args.cmd : typeof args?.script === 'string' ? args.script : '';
    await recordObservedToolResult(
      exec?.agent?.id,
      { callId: String(exec?.callId || ''), name: String(exec?.name || ''), args: args ?? {}, command, output: collectText(result), isError: false },
      'tools/result'
    );
  };
  const onSessionEvent = async (session: any, event: any): Promise<void> => {
    if (event?.type !== 'tool/call' && event?.type !== 'tool/result') return;
    const sessionId = String(session?.id || '');
    let pending = pendingSessionCalls.get(sessionId);
    if (!pending) {
      pending = new Map();
      pendingSessionCalls.set(sessionId, pending);
    }
    const observed = readSessionToolResult(session, event, pending);
    if (pending.size === 0) pendingSessionCalls.delete(sessionId);
    if (observed) await recordObservedToolResult(sessionId, observed, 'session/event');
  };
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: API_PATH, handler: handleApi }), 'dsh-pr-tracker: web api');
  ctx.effect(
    () =>
      ctx.on('tools/result', (exec: any, result: any) => {
        void onToolResult(exec, result).catch(error => logListener('listener-error', { source: 'tools/result', error: messageOf(error) }));
      }),
    'dsh-pr-tracker: tool create detection'
  );
  ctx.effect(
    () =>
      ctx.on('session/event', (session: any, event: any) => {
        void onSessionEvent(session, event).catch(error => logListener('listener-error', { source: 'session/event', sessionId: String(session?.id || ''), error: messageOf(error) }));
      }),
    'dsh-pr-tracker: durable session create detection'
  );
  ctx.effect(
    () => () => {
      pendingSessionCalls.clear();
      handledCreationCalls.clear();
    },
    'dsh-pr-tracker: listener state'
  );
  ctx.effect(() => {
    restartPollTimer = () => {
      if (pollTimerDispose) {
        try {
          pollTimerDispose();
        } catch {
          /* ignore */
        }
        pollTimerDispose = null;
      }
      pollTimerDispose = ctx.timer.interval(() => {
        void pollOnce();
      }, currentConfig.pollIntervalSeconds * 1000);
    };
    restartPollTimer();
    return () => {
      restartPollTimer = null;
      if (pollTimerDispose) {
        try {
          pollTimerDispose();
        } catch {
          /* ignore */
        }
        pollTimerDispose = null;
      }
    };
  }, 'dsh-pr-tracker: poll interval');
  ctx.effect(() => {
    const dispose = ctx.timer.timeout(() => {
      void pollOnce();
    }, 2500);
    return () => {
      try {
        dispose?.();
      } catch {
        /* ignore */
      }
    };
  }, 'dsh-pr-tracker: initial poll');
  ctx.effect(
    () => () => {
      void persistChain.finally(() => {
        try {
          store?.close();
        } catch {
          /* ignore */
        }
        store = null;
      });
    },
    'dsh-pr-tracker: sqlite store'
  );
}
