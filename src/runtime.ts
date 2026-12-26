import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
// Domain rules
import {
  analysisFingerprint,
  assistantTextFromRecords,
  attachFileLinks,
  autoAnalysisUsed,
  buildAnalysisPrompt,
  buildFixPrompt,
  expandPathTemplate,
  extractAnalysisFromRecords,
  extractOwnedOpenPrs,
  extractPrCreates,
  extractPrObject,
  findArrayWith,
  isAnalysisCurrent,
  isPollWindowTime,
  isReviewComment,
  isWithinPollWindow,
  mergeAnalysisSuggestions,
  mergeDiscoveryRepos,
  normalizeAnalysis,
  normalizeComment,
  normalizePr,
  normalizeRun,
  parseGitCodeLogin,
  parseJsonLoose,
  parsePrRef,
  readSessionToolResult,
  reviewNotificationFingerprint,
  summarizePipelineForHead,
  syncAnalysisDecisions,
  syncSuggestionResolution,
  validatePathTemplate
} from './core.js';
import { openStore, type TrackerStore } from './store.js';
import { API_PATH, DB_FILE, CONFIG_FILE, DATA_DIR } from './locations.js';
import { asRecord, messageOf, sleep, toBoolean } from './shared/util.js';
import { SerialQueue } from './shared/serial-queue.js';
import { KeyedLock } from './shared/keyed-lock.js';
import { AUTH_MESSAGE, cleanError, collectText, runGitcode } from './adapters/process.js';
import { fsPathKey, isPathWithin, pathExists, repoUrlMatches, sameFsPath } from './adapters/paths.js';
import {
  normalizeRuntimeConfig,
  normalizeFeishuConfig,
  normalizeFix,
  normalizeNotify,
  emptyAnalysis,
  normalizeAnalysisModel,
  createPrRecord,
  INSTALL_MODES,
  type NotifyState,
  type RuntimeConfig
} from './config.js';
import {
  cleanupAnalysisWorktree,
  cleanupClosedWorktrees,
  cleanupFixWorktree,
  deleteLocalResources,
  gitRun,
  installWorktreeDependencies,
  listGitWorktrees,
  prepareAnalysisWorktree,
  prepareFixWorktree,
  readGitRemotes
} from './adapters/git.js';
import { fetchPrFiles } from './adapters/gitcode.js';
import { detailPr, normalizeStoredPr, summarizePr } from './presenters.js';
import { createLarkGateway } from './adapters/lark.js';
import { createRequestHandler } from './server/routes.js';
import { NotificationService } from './application/notification-service.js';
import type { NotificationKind } from './application/notification-attempts.js';
import type { AnalysisRunTransaction, AnalysisRunTrigger } from './storage/analysis-history.js';
import type { Pr } from './types.js';
const templateListField = z.preprocess(value => {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  return list.map(item => String(item ?? '').trim()).filter(Boolean);
}, z.array(z.string()));
export const inject = ['webServer', 'timer', 'sessionController', 'workspaceRegistry', 'tools', 'agents', 'llm'];
export function apply(ctx: any, config: any): void {
  const baseConfig = normalizeRuntimeConfig(config);
  const currentConfig = { ...baseConfig, localPathTemplates: [...baseConfig.localPathTemplates] };
  const feishu = normalizeFeishuConfig(config?.feishu);
  const state = { prs: [] as Pr[], authError: '', updatedAt: '' };
  const discovery = { repos: [] as string[], errors: [] as string[], updatedAt: '' };
  type AnalysisJob = {
    generation: number;
    controller: AbortController;
    promise: Promise<void>;
    sessionId?: string;
    runId: string;
    startedAt: string;
    trigger: AnalysisRunTrigger;
    model: string;
  };
  class AnalysisCancelled extends Error {
    constructor() {
      super('analysis job was cancelled');
    }
  }
  const analysisJobs = new Map<string, AnalysisJob>();
  // Every read-modify-write of `state` (and every local resource operation) runs here.
  // Long-running analysis and Feishu calls run outside the queue and commit through it.
  const stateQueue = new SerialQueue();
  const prLocks = new KeyedLock();
  const resourceQueue = new SerialQueue();
  const configQueue = new SerialQueue();
  let disposed = false,
    refreshPending = false,
    refreshPendingForce = false,
    postCreateRefreshTimer: ReturnType<typeof setTimeout> | null = null,
    refreshCycle: Promise<void> | null = null,
    pollRun: Promise<void> | null = null,
    shutdownPromise: Promise<void> | null = null,
    analysisGeneration = 0;
  // Requests and listener callbacks are tracked so shutdown can wait for work
  // that already passed the disposed check, then close SQLite exactly once.
  const inFlight = new Set<Promise<unknown>>();
  const diagnosticWrites = new Set<Promise<void>>();
  const track = <T>(task: Promise<T>): Promise<T> => {
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task)).catch(() => {});
    return task;
  };
  let loadPromise: Promise<void> | null = null,
    persistChain = Promise.resolve();
  let analysisChain = Promise.resolve(),
    gitCodeLogin = '',
    configLoadPromise: Promise<void> | null = null;
  let pollTimerDispose: (() => void) | null = null,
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
  // Persist an immutable snapshot in call order. Async writers can never race this snapshot.
  const persist = (analysisRun?: AnalysisRunTransaction): Promise<void> => {
    const snapshot = structuredClone({ prs: state.prs, authError: state.authError, updatedAt: state.updatedAt });
    const history = analysisRun ? structuredClone(analysisRun) : undefined;
    persistChain = persistChain
      .then(() => ensureStore().saveState(snapshot as any, history))
      .catch(error => console.warn('[dsh-pr-tracker] save state failed:', messageOf(error)));
    return persistChain;
  };
  const touch = async (analysisRun?: AnalysisRunTransaction): Promise<void> => {
    state.updatedAt = new Date().toISOString();
    await persist(analysisRun);
  };
  // Loading performs file, SQLite and Git inspection outside stateQueue. It only
  // publishes the detached result in one short transaction, so a slow or
  // unreachable repository can never block reads/commits for other PRs.
  // Callers must await ensureLoaded() before entering stateQueue.
  const ensureLoaded = (): Promise<void> =>
    loadPromise ||
    (loadPromise = (async () => {
      await ensureConfigLoaded();
      const db = ensureStore();
      const loaded: any = db.loadState();
      const prs = (loaded.prs as Pr[]).map(normalizeStoredPr);
      let stateChanged = false;
      for (const pr of prs) {
        if (pr.analysis?.status === 'running') {
          pr.analysis.status = 'error';
          pr.analysis.error = pr.analysis.error || '服务重启导致分析中断';
          pr.analysis.finishedAt = pr.analysis.finishedAt || new Date().toISOString();
          stateChanged = true;
        }
        const before = `${pr.repoPath || ''}\u0000${pr.cwd || ''}`;
        try {
          await ensurePrLocalPath(pr);
        } catch (error) {
          console.warn('[dsh-pr-tracker] resolve local path failed:', messageOf(error));
        }
        if (`${pr.repoPath || ''}\u0000${pr.cwd || ''}` !== before) stateChanged = true;
      }
      await stateQueue.run(async () => {
        state.prs = prs;
        state.authError = loaded.authError;
        state.updatedAt = loaded.updatedAt;
        if (stateChanged) await touch();
      });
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
  const listDiscoveryRepos = async (config: RuntimeConfig, knownRepos: string[]): Promise<string[]> => {
    const candidateDirs = new Set<string>();
    try {
      const workspaces = typeof ctx.workspaceRegistry?.list === 'function' ? ctx.workspaceRegistry.list() : [];
      for (const workspace of workspaces || []) if (workspace?.path) candidateDirs.add(path.resolve(String(workspace.path)));
    } catch {
      /* configured root remains available */
    }
    const root = String(config.localRepoRoot || '').trim();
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
    return mergeDiscoveryRepos(knownRepos, remoteSets);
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
  // Resolves only local paths on the supplied snapshot. Callers commit the result
  // through stateQueue; this helper never touches live tracker state or storage.
  const ensurePrLocalPath = async (pr: Pr): Promise<string> => {
    if (!pr) return '';
    const beforeRepo = pr.repoPath || '';
    let repoPath = beforeRepo && (await isDirectory(beforeRepo)) ? beforeRepo : '';
    if (!repoPath) repoPath = await resolveRepoPath(pr, pr.cwd || '');
    if (repoPath) pr.repoPath = repoPath;
    const cwdOk = pr.cwd ? await isDirectory(pr.cwd) : false;
    if (repoPath && (!pr.cwd || !cwdOk)) pr.cwd = repoPath;
    else if (!pr.cwd && currentConfig.localRepoRoot && (await isDirectory(currentConfig.localRepoRoot))) pr.cwd = currentConfig.localRepoRoot;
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
    if (!Array.isArray(pr.analysis.suggestions)) pr.analysis.suggestions = [];
    return Object.assign(pr.analysis, {
      worktreeDir: typeof pr.analysis.worktreeDir === 'string' ? pr.analysis.worktreeDir : '',
      sourceCommit: typeof pr.analysis.sourceCommit === 'string' ? pr.analysis.sourceCommit : '',
      usedLatest: typeof pr.analysis.usedLatest === 'boolean' ? pr.analysis.usedLatest : false,
      autoAnalyzed: autoAnalysisUsed(pr.analysis)
    });
  };
  const notifications = new NotificationService({
    stateQueue,
    findLivePr: key => findLivePr(key),
    ensureNotify,
    ensureAnalysis,
    touch,
    isDisposed: () => disposed,
    autoAnalysisEnabled: () => currentConfig.autoAnalysis,
    feishu,
    lark: createLarkGateway(() => feishu)
  });
  const invalidateNotifyAttempts = (key: string, kind?: NotificationKind): void => notifications.invalidate(key, kind);
  const maybeNotifyPipeline = (pr: Pr): Promise<void> => notifications.maybeNotifyPipeline(pr);
  const maybeNotifyReview = (pr: Pr): Promise<void> => notifications.maybeNotifyReview(pr);
  const maybeNotifyMergeable = (pr: Pr): Promise<void> => notifications.maybeNotifyMergeable(pr);
  type PrDataFetch = {
    now: string;
    repoPath: string;
    cwd: string;
    view?: Pr;
    pipeline?: { kind: 'none' | 'auth' | 'error' | 'ok'; error?: string; runs?: any[]; status?: string };
  };
  type PrDataResult = { live: boolean; ok: boolean; error?: string };
  const readPrSnapshot = async (key: string): Promise<Pr | null> => {
    await ensureLoaded();
    return stateQueue.run(async () => {
      const pr = findLivePr(key);
      return pr ? structuredClone(pr) : null;
    });
  };
  // Network/Git work happens only against this detached snapshot. It is never
  // merged back into live state unless the PR still exists.
  const fetchPrData = async (pr: Pr, now: string): Promise<PrDataFetch> => {
    await ensurePrLocalPath(pr);
    const cwd = pr.repoPath || pr.cwd || undefined,
      fetched: PrDataFetch = { now, repoPath: String(pr.repoPath || ''), cwd: String(pr.cwd || '') };
    const view = await runGitcode(['pr', 'view', String(pr.number), '-R', pr.repo, '--json'], cwd);
    if (view.auth) {
      fetched.view = { error: AUTH_MESSAGE, auth: true };
      return fetched;
    }
    if (view.status !== 0) {
      fetched.view = { error: cleanError(view) || 'gitcode pr view 执行失败', auth: false };
      return fetched;
    }
    const parsed = parseJsonLoose(view.stdout);
    if (!parsed) {
      fetched.view = { error: '无法解析 gitcode pr view 的 JSON 输出', auth: false };
      return fetched;
    }
    const normalized = normalizePr(extractPrObject(parsed), pr.repo, pr.number);
    fetched.view = { ...normalized };
    const runsResult = await runGitcode(['actions', 'run', 'list', '-R', pr.repo, '--pr', String(pr.number), '--json'], cwd);
    if (runsResult.auth) fetched.pipeline = { kind: 'auth', error: AUTH_MESSAGE };
    else if (runsResult.status !== 0) fetched.pipeline = { kind: 'error', error: cleanError(runsResult) || '获取流水线失败' };
    else {
      const runsParsed = parseJsonLoose(runsResult.stdout);
      const keys = ['id', 'runId', 'run_id', 'pipelineId', 'pipeline_id', 'workflowRunId', 'workflow_run_id', 'status', 'name'];
      const runsArray = findArrayWith(runsParsed, (item: any) => keys.some(key => key in item)) ?? [];
      const runs = runsArray.map((item: any) => normalizeRun(item, pr.repo));
      fetched.pipeline = { kind: 'ok', runs, status: summarizePipelineForHead(runs, normalized.headSha, normalized.pipelineHint || '') };
    }
    return fetched;
  };
  const commitPrData = (key: string, fetched: PrDataFetch): Promise<PrDataResult> =>
    stateQueue.run(async () => {
      const pr = findLivePr(key);
      if (!pr) return { live: false, ok: false, error: '该 PR 已被删除' };
      pr.lastRefreshedAt = fetched.now;
      if (fetched.repoPath) pr.repoPath = fetched.repoPath;
      if (fetched.cwd) pr.cwd = fetched.cwd;
      const view = fetched.view || {};
      if (view.error) {
        pr.error = String(view.error);
        if (view.auth) state.authError = pr.error;
        notifications.resetReady(pr);
        await touch();
        return { live: true, ok: false, error: pr.error };
      }
      // fetchPrData already normalized the remote payload. Re-normalizing here
      // would drop flat fields such as branch/base and fork metadata.
      Object.assign(pr, view, { error: '' });
      if (pr.state === 'open') {
        delete pr.worktreesCleanedAt;
        pr.cleanupWarning = '';
      }
      if (pr.fix && pr.fix.baseCommit) pr.fix.stale = Boolean(pr.headSha && pr.fix.baseCommit !== pr.headSha);
      state.authError = '';
      let notifyPipeline = false;
      const pipeline = fetched.pipeline;
      if (pipeline) {
        if (pipeline.kind === 'auth' || pipeline.kind === 'error') {
          pr.pipeline = { ...(pr.pipeline || { runs: [], status: pr.pipelineHint || 'none' }), updatedAt: fetched.now, error: pipeline.error };
          if (pipeline.kind === 'auth') state.authError = pipeline.error || AUTH_MESSAGE;
        } else if (pipeline.kind === 'ok') {
          pr.pipeline = { runs: pipeline.runs || [], status: pipeline.status || 'none', updatedAt: fetched.now, error: '' };
          notifyPipeline = true;
        }
      }
      await touch();
      if (notifyPipeline) void maybeNotifyPipeline(pr).catch(error => console.warn('[dsh-pr-tracker] pipeline notification failed:', messageOf(error)));
      return { live: true, ok: true };
    });
  type CommentsFetch = { now: string; repoPath: string; cwd: string; ok: boolean; auth?: boolean; error?: string; comments?: any[] };
  const fetchCommentsData = async (pr: Pr, now: string): Promise<CommentsFetch> => {
    await ensurePrLocalPath(pr);
    const cwd = pr.repoPath || pr.cwd || undefined,
      fetched: CommentsFetch = { now, repoPath: String(pr.repoPath || ''), cwd: String(pr.cwd || ''), ok: false };
    const result = await runGitcode(['pr', 'comments', String(pr.number), '-R', pr.repo, '--json', '--limit', '500'], cwd);
    if (result.auth) return { ...fetched, auth: true, error: AUTH_MESSAGE };
    if (result.status !== 0) return { ...fetched, error: cleanError(result) || '获取检视意见失败' };
    const parsed = parseJsonLoose(result.stdout);
    if (!parsed) return { ...fetched, error: '无法解析 gitcode pr comments 的 JSON 输出' };
    const array = findArrayWith(parsed, (item: any) => ['body', 'content', 'note', 'text', 'message', 'comment'].some(key => key in item)) ?? [];
    const incoming = array.map((raw: any, index: number) => normalizeComment(raw, pr.repo, pr.number, index));
    const needsFileLinks = incoming.some((comment: any) => comment.isAi && comment.isReview && (comment.line !== '' || comment.path));
    const changedFiles = needsFileLinks ? await fetchPrFiles(pr, cwd) : [];
    attachFileLinks(incoming, changedFiles, { repo: pr.repo, headSha: pr.headSha, number: pr.number });
    return { ...fetched, ok: true, comments: incoming };
  };
  const commitCommentsData = (key: string, fetched: CommentsFetch): Promise<PrDataResult> =>
    stateQueue.run(async () => {
      const pr = findLivePr(key);
      if (!pr) return { live: false, ok: false, error: '该 PR 已被删除' };
      if (fetched.repoPath) pr.repoPath = fetched.repoPath;
      if (fetched.cwd) pr.cwd = fetched.cwd;
      pr.commentsPulledAt = fetched.now;
      if (!fetched.ok) {
        pr.commentsError = fetched.error || '获取检视意见失败';
        if (fetched.auth) state.authError = pr.commentsError;
        notifications.resetReady(pr);
        await touch();
        return { live: true, ok: false, error: pr.commentsError };
      }
      const existing = new Map((pr.comments || []).map((comment: any) => [comment.id, comment]));
      pr.comments = (fetched.comments || []).map((comment: any) => {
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
      pr.commentsError = '';
      if (pr.analysis) {
        const analysis = ensureAnalysis(pr);
        // Resolution is independent from the verdict table: update durable marks
        // on every successful pull, even when the latest analysis is stale.
        syncSuggestionResolution(analysis.suggestions, pr.comments, fetched.now);
        if (isAnalysisCurrent(analysis, pr.comments)) syncAnalysisDecisions(pr.comments, analysis.items);
      }
      const analysisRun = maybeStartAnalysis(pr);
      void maybeNotifyReview(pr).catch(error => console.warn('[dsh-pr-tracker] review notification failed:', messageOf(error)));
      void maybeNotifyMergeable(pr).catch(error => console.warn('[dsh-pr-tracker] mergeable notification failed:', messageOf(error)));
      await touch(analysisRun);
      return { live: true, ok: true };
    });
  // The caller must hold the PR's per-key lock. Both operations fetch outside
  // stateQueue and commit only to the still-live record.
  const refreshPrLocked = async (key: string): Promise<PrDataResult> => {
    const snapshot = await readPrSnapshot(key);
    if (!snapshot) return { live: false, ok: false, error: '未找到该 PR' };
    return commitPrData(key, await fetchPrData(snapshot, new Date().toISOString()));
  };
  const pullCommentsLocked = async (key: string): Promise<PrDataResult> => {
    const snapshot = await readPrSnapshot(key);
    if (!snapshot) return { live: false, ok: false, error: '未找到该 PR' };
    return commitCommentsData(key, await fetchCommentsData(snapshot, new Date().toISOString()));
  };
  const syncPrKey = (key: string, options: { refresh?: boolean; pull?: boolean } = {}): Promise<PrDataResult> =>
    prLocks.run(key, async () => {
      let result: PrDataResult = { live: true, ok: true };
      if (options.refresh !== false) {
        result = await refreshPrLocked(key);
        if (!result.live || !result.ok) return result;
      }
      if (options.pull !== false) return pullCommentsLocked(key);
      return result;
    });
  // Caller holds the PR lock. The global resource lock guards worktree and
  // branch mutations against creation/sweep on other PRs.
  const cleanupClosedPrLocked = async (key: string): Promise<void> =>
    resourceQueue.run(async () => {
      const snapshot = await readPrSnapshot(key);
      if (!snapshot || (snapshot.state !== 'merged' && snapshot.state !== 'closed') || analysisJobs.has(key) || snapshot.analysis?.status === 'running') return;
      const working = structuredClone(snapshot);
      const changed = await cleanupClosedWorktrees(working, { deleteFixBranchOnMerge: currentConfig.deleteFixBranchOnMerge });
      if (!changed) return;
      await stateQueue.run(async () => {
        // An analysis may have started while Git was running. Never erase its
        // just-prepared worktree metadata; the cleanup warning can be retried.
        const pr = findLivePr(key);
        if (!pr || analysisJobs.has(key) || ensureAnalysis(pr).status === 'running') return;
        pr.worktreesCleanedAt = working.worktreesCleanedAt;
        pr.cleanupWarning = working.cleanupWarning;
        const analysis = ensureAnalysis(pr);
        analysis.worktreeDir = working.analysis?.worktreeDir || '';
        pr.fix = normalizeFix(working.fix);
        await touch();
      });
    });
  let orphanSweep: Promise<void> | null = null;
  const sweepOrphanWorktrees = (): Promise<void> => {
    if (orphanSweep) return orphanSweep;
    orphanSweep = resourceQueue
      .run(async () => {
        if (disposed) return;
        const { roots, inUse } = await stateQueue.run(async () => {
          const roots = new Set<string>(),
            inUse = new Set<string>();
          for (const pr of state.prs) {
            if (pr.workspaceDir) roots.add(path.resolve(pr.workspaceDir));
            if (pr.repoPath) roots.add(path.dirname(path.resolve(pr.repoPath)));
            for (const dir of [pr.analysis?.worktreeDir, pr.fix?.worktreeDir]) if (dir) inUse.add(fsPathKey(dir));
          }
          if (currentConfig.localRepoRoot) roots.add(path.resolve(currentConfig.localRepoRoot));
          try {
            for (const workspace of ctx.workspaceRegistry?.list?.() ?? []) if (workspace?.path) roots.add(path.resolve(String(workspace.path)));
          } catch {
            /* workspace registry is optional for the sweep */
          }
          return { roots, inUse };
        });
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
      })
      .finally(() => {
        orphanSweep = null;
      });
    return orphanSweep;
  };
  const analysisRunComments = (pr: Pr): unknown[] =>
    structuredClone((pr.comments || []).filter((comment: any) => comment && isReviewComment(comment)));
  const analysisRunModel = (): string => {
    const model = currentConfig.analysisModel;
    return model ? `${model.provider}/${model.model}` : '';
  };
  const maybeStartAnalysis = (pr: Pr, options: any = {}): AnalysisRunTransaction | undefined => {
    if ((!currentConfig.autoAnalysis && !options.force) || !pr || (pr.state !== 'open' && !options.force)) return;
    const trigger: AnalysisRunTrigger = options.force ? 'manual' : 'auto';
    const analysis = ensureAnalysis(pr),
      fingerprint = analysisFingerprint(pr.comments),
      startedAt = new Date().toISOString();
    const startRun = (): { runId: string; transaction: AnalysisRunTransaction } => {
      const runId = randomUUID();
      return {
        runId,
        transaction: {
          start: {
            runId,
            prKey: pr.key,
            trigger,
            startedAt,
            fingerprint,
            headSha: String(pr.headSha || ''),
            comments: analysisRunComments(pr)
          }
        }
      };
    };
    if (!options.force) {
      if (analysis.status === 'running') return;
      if (analysis.fingerprint === fingerprint && (analysis.status === 'done' || analysis.status === 'error')) return;
    }
    if (analysisJobs.has(pr.key)) return;
    if (!(pr.comments || []).some((comment: any) => comment && isReviewComment(comment) && !comment.resolved)) {
      const { runId, transaction } = startRun();
      Object.assign(analysis, { status: 'done', fingerprint, error: '' });
      return { ...transaction, finish: { runId, status: 'skipped', finishedAt: new Date().toISOString() } };
    }
    // Automatic analysis is lifetime-limited to one attempt per PR; manual re-analysis below is not limited.
    if (!options.force && analysis.autoAnalyzed) return;
    if (!options.force) analysis.autoAnalyzed = true;
    const cwd = pr.repoPath || pr.cwd || '';
    if (!cwd) {
      const error = '该 PR 未找到本地代码目录，请检查列表页“配置”中的本地仓库根目录和目录模板',
        finishedAt = new Date().toISOString(),
        { runId, transaction } = startRun();
      Object.assign(analysis, { status: 'error', fingerprint, error, finishedAt });
      return { ...transaction, finish: { runId, status: 'failed', finishedAt, fingerprint, headSha: String(pr.headSha || ''), error } };
    }
    const { runId, transaction } = startRun();
    Object.assign(analysis, { status: 'running', fingerprint, startedAt, finishedAt: '', error: '' });
    const generation = ++analysisGeneration,
      controller = new AbortController();
    const job: AnalysisJob = { generation, controller, promise: Promise.resolve(), runId, startedAt, trigger, model: analysisRunModel() };
    job.promise = analysisChain
      .then(() => runAnalysis(pr.key, generation, fingerprint, runId))
      .catch(error => {
        if (!(error instanceof AnalysisCancelled)) console.warn('[dsh-pr-tracker] analysis failed:', messageOf(error));
      })
      .finally(() => {
        if (analysisJobs.get(pr.key)?.generation === generation) analysisJobs.delete(pr.key);
      });
    analysisJobs.set(pr.key, job);
    analysisChain = job.promise.catch(() => {});
    return transaction;
  };
  const archiveAnalysisSession = async (sessionId: string): Promise<void> => {
    if (!sessionId) return;
    try {
      if (typeof ctx.workspaceRegistry?.archiveSession === 'function') await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
    } catch (error) {
      console.warn('[dsh-pr-tracker] archive analysis session failed:', messageOf(error));
    }
  };
  const findLivePr = (key: string): Pr | undefined => state.prs.find(item => item.key === key);
  const isAnalysisActive = (key: string, generation: number): boolean => !disposed && analysisJobs.get(key)?.generation === generation;
  const requireAnalysisPr = (key: string, generation: number): Pr => {
    const pr = isAnalysisActive(key, generation) ? findLivePr(key) : undefined;
    if (!pr) throw new AnalysisCancelled();
    return pr;
  };
  const runAnalysis = async (key: string, generation: number, fingerprint: string, runId: string): Promise<void> => {
    let sessionId = '';
    let runHeadSha = String(findLivePr(key)?.headSha || '');
    let runSourceCommit = '';
    const active = analysisJobs.get(key);
    const runModel = active?.generation === generation ? active.model : analysisRunModel();
    const controller = active?.generation === generation ? active.controller : new AbortController();
    if (!isAnalysisActive(key, generation)) controller.abort();
    const withTimeout = (ms: number): AbortSignal => AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]);
    const commit = <T>(change: (pr: Pr) => T | Promise<T>): Promise<T> =>
      stateQueue.run(async () => {
        const pr = requireAnalysisPr(key, generation);
        return change(pr);
      });
    const markRunCancelled = async (): Promise<void> => {
      try {
        await persist({
          finish: {
            runId,
            status: 'cancelled',
            finishedAt: new Date().toISOString(),
            fingerprint,
            headSha: runHeadSha,
            sourceCommit: runSourceCommit,
            sessionId,
            model: runModel,
            error: '分析已取消'
          }
        });
      } catch (persistError) {
        console.warn('[dsh-pr-tracker] analysis history update failed:', messageOf(persistError));
      }
    };
    try {
      const initial = await commit(async pr => {
        const analysis = ensureAnalysis(pr),
          previousSessionId = analysis.sessionId;
        Object.assign(analysis, { status: 'running', fingerprint, sessionId: '', finishedAt: '', error: '' });
        await touch();
        return {
          pr: structuredClone(pr),
          comments: (pr.comments || []).filter((comment: any) => comment && isReviewComment(comment) && !comment.resolved),
          previousSessionId,
          headSha: String(pr.headSha || '')
        };
      });
      runHeadSha = initial.headSha;
      if (initial.previousSessionId) await archiveAnalysisSession(initial.previousSessionId);
      if (!isAnalysisActive(key, generation)) throw new AnalysisCancelled();
      if (initial.comments.length === 0) {
        await commit(async pr => {
          const analysis = ensureAnalysis(pr),
            finishedAt = new Date().toISOString();
          Object.assign(analysis, { status: 'done', finishedAt, error: '' });
          await touch({
            finish: {
              runId,
              status: 'skipped',
              finishedAt,
              fingerprint: String(analysis.fingerprint || fingerprint),
              headSha: String(pr.headSha || ''),
              sourceCommit: '',
              sessionId: String(analysis.sessionId || ''),
              model: runModel,
              error: ''
            }
          });
        });
        return;
      }
      const repoPath = initial.pr.repoPath || initial.pr.cwd || '';
      if (!repoPath) throw new Error('该 PR 缺少本地工作目录信息，无法检出源分支');
      // Git preparation is slow and must not block state reads. The per-PR and
      // resource locks keep it ordered against delete, cleanup and other jobs.
      const prepared = await prLocks.run(key, async () => {
        if (!isAnalysisActive(key, generation)) throw new AnalysisCancelled();
        return resourceQueue.run(async () => {
          if (!isAnalysisActive(key, generation)) throw new AnalysisCancelled();
          const snapshot = await commit(pr => structuredClone(pr));
          const workspace = await ensureWorkspaceForRepo(snapshot, repoPath);
          snapshot.workspaceDir = workspace.path;
          const worktree = await prepareAnalysisWorktree(snapshot, repoPath, workspace.path);
          // Publish the directory only after it exists. The transaction checks
          // the job generation again so a cancelled analysis never resurrects.
          return commit(async pr => {
            const preparedPr = structuredClone(pr);
            pr.workspaceDir = workspace.path;
            Object.assign(ensureAnalysis(pr), { worktreeDir: worktree.dir, sourceCommit: worktree.commit, usedLatest: Boolean(worktree.usedLatest) });
            await touch();
            return { workspace, worktree, pr: preparedPr };
          });
        });
      });
      runSourceCommit = prepared.worktree.commit;
      if (!isAnalysisActive(key, generation)) throw new AnalysisCancelled();
      const created = await createAgentSession(prepared.pr, prepared.workspace);
      sessionId = created.sessionId;
      const activeJob = analysisJobs.get(key);
      if (activeJob?.generation === generation) activeJob.sessionId = sessionId;
      await commit(async pr => {
        ensureAnalysis(pr).sessionId = sessionId;
        await touch();
      });
      await applyAnalysisModel(sessionId);
      const prompt = buildAnalysisPrompt({
        pr: prepared.pr,
        comments: initial.comments,
        repoPath: prepared.worktree.dir,
        cwd: prepared.workspace.path,
        workspaceDir: prepared.workspace.path,
        analysisWorktreeDir: prepared.worktree.dir,
        sourceCommit: prepared.worktree.commit
      });
      await ctx.sessionController.prompt({ requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }] }, withTimeout(30000));
      const deadline = Date.now() + currentConfig.analysisTimeoutSeconds * 1000;
      let raw: any = null,
        lastText = '',
        lastReason = '';
      while (Date.now() < deadline) {
        if (!isAnalysisActive(key, generation)) throw new AnalysisCancelled();
        const remaining = Math.max(1000, deadline - Date.now()),
          waited = await ctx.sessionController.wait({ sessionId, timeoutMs: Math.min(remaining, 15000), maxMessages: 100 }, withTimeout(Math.min(remaining, 15000) + 5000));
        if (!isAnalysisActive(key, generation)) throw new AnalysisCancelled();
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
      await commit(async pr => {
        // The agent ran against a snapshot, but the result must be reconciled
        // with the comments that still exist when it commits.
        const normalized = normalizeAnalysis(raw, pr.comments),
          analysis = ensureAnalysis(pr),
          now = new Date().toISOString();
        analysis.suggestions = mergeAnalysisSuggestions(analysis.suggestions, raw, pr.comments, now);
        Object.assign(analysis, { summary: normalized.summary, items: normalized.items, status: 'done', finishedAt: now, error: '' });
        syncAnalysisDecisions(pr.comments, normalized.items);
        await touch({
          finish: {
            runId,
            status: 'done',
            finishedAt: now,
            fingerprint,
            headSha: String(pr.headSha || ''),
            sourceCommit: runSourceCommit,
            sessionId: String(analysis.sessionId || ''),
            model: runModel,
            summary: normalized.summary,
            error: '',
            items: normalized.items.map(item => ({
              commentId: String(item.commentId),
              verdict: String(item.verdict || ''),
              reason: String(item.reason || ''),
              suggestion: String(item.suggestion || '')
            }))
          }
        });
      });
    } catch (error) {
      const cancelled = error instanceof AnalysisCancelled || !isAnalysisActive(key, generation);
      if (cancelled) {
        await markRunCancelled();
        try {
          if (sessionId) await ctx.sessionController.cancel({ sessionId });
        } catch {
          /* ignore cancel failure */
        }
      } else {
        try {
          await commit(async pr => {
            const analysis = ensureAnalysis(pr);
            analysis.status = 'error';
            analysis.error = messageOf(error);
            analysis.finishedAt = new Date().toISOString();
            await touch({
              finish: {
                runId,
                status: 'failed',
                finishedAt: analysis.finishedAt,
                fingerprint,
                headSha: String(pr.headSha || ''),
                sourceCommit: runSourceCommit,
                sessionId: String(analysis.sessionId || ''),
                model: runModel,
                error: analysis.error
              }
            });
          });
        } catch (commitError) {
          if (!(commitError instanceof AnalysisCancelled)) throw commitError;
          await markRunCancelled();
        }
        try {
          if (sessionId) await ctx.sessionController.cancel({ sessionId });
        } catch {
          /* ignore cancel failure */
        }
      }
    } finally {
      // Notifications only observe the committed, still-live state.
      try {
        await stateQueue.run(async () => {
          const pr = requireAnalysisPr(key, generation);
          void maybeNotifyReview(pr).catch(error => console.warn('[dsh-pr-tracker] review notification failed:', messageOf(error)));
        });
      } catch (error) {
        if (!(error instanceof AnalysisCancelled) && !disposed) console.warn('[dsh-pr-tracker] analysis notification scheduling failed:', messageOf(error));
      }
    }
  };
  // Discovery does its Git/network work against snapshots and commits only the
  // newly discovered records in one short state transaction.
  const discoverNewPrs = async (): Promise<void> => {
    await ensureLoaded();
    const { config, knownRepos, knownKeys } = await stateQueue.run(async () => ({
      config: publicConfig(),
      knownRepos: state.prs.map(pr => pr.repo),
      knownKeys: new Set(state.prs.map(pr => pr.key))
    }));
    const repos = await listDiscoveryRepos(config, knownRepos),
      errors: string[] = [],
      foundKeys = new Set(knownKeys),
      candidates: Array<{ create: any; repoPath: string; now: string }> = [];
    let login = gitCodeLogin;
    if (repos.length > 0 && !login) {
      const auth = await runGitcode(['auth', 'status']);
      login = parseGitCodeLogin(`${auth.stdout}\n${auth.stderr}`);
      if (login) gitCodeLogin = login;
      else errors.push(cleanError(auth) || '无法识别 gitcode 登录用户');
    }
    if (login) {
      for (const repo of repos) {
        const result = await runGitcode(['pr', 'list', '-R', repo, '--state', 'open', '--sort', 'created', '--direction', 'desc', '--limit', '30', '--json']);
        if (result.status !== 0) {
          const error = cleanError(result);
          errors.push(`${repo}: ${error}`);
          console.warn(`[dsh-pr-tracker] discover PRs failed for ${repo}:`, error);
          continue;
        }
        for (const create of extractOwnedOpenPrs(result.stdout, repo, login, foundKeys)) {
          foundKeys.add(create.key);
          candidates.push({ create, repoPath: await resolveRepoPath(create, config.localRepoRoot), now: new Date().toISOString() });
        }
      }
    }
    const discovered = await stateQueue.run(async () => {
      const added: string[] = [],
        liveKeys = new Set(state.prs.map(pr => pr.key));
      for (const candidate of candidates) {
        if (liveKeys.has(candidate.create.key)) continue;
        const { create, repoPath, now } = candidate;
        state.prs.push(createPrRecord(create, { createdAt: create.createdAt || now, recordedAt: now, cwd: repoPath || config.localRepoRoot, repoPath }, now));
        liveKeys.add(create.key);
        added.push(create.key);
      }
      discovery.repos = [...repos];
      discovery.errors = [...errors];
      discovery.updatedAt = new Date().toISOString();
      await touch();
      return added;
    });
    if (discovered.length > 0) console.log(`[dsh-pr-tracker] discovered new PRs: ${discovered.join(', ')}`);
  };
  // This pass owns the refresh cycle, but never the global state lock. Each PR
  // is synchronized under its own lock; state writes are short transactions.
  const refreshAllLocked = async (force: boolean): Promise<void> => {
    await ensureLoaded();
    if (isConfigured()) await discoverNewPrs();
    const keys = await stateQueue.run(async () => state.prs.map(pr => pr.key));
    for (const key of keys) {
      if (disposed) break;
      await prLocks.run(key, async () => {
        const snapshot = await readPrSnapshot(key);
        if (!snapshot) return;
        const closed = snapshot.state === 'merged' || snapshot.state === 'closed';
        if (!closed || force) {
          const refreshed = await refreshPrLocked(key);
          if (refreshed.live && refreshed.ok) await pullCommentsLocked(key);
        }
        const latest = await readPrSnapshot(key);
        if (!latest) return;
        const retryMergedBranch = latest.state === 'merged' && Boolean(latest.fix?.branch) && currentConfig.deleteFixBranchOnMerge !== false;
        if (
          (latest.state === 'merged' || latest.state === 'closed') &&
          (latest.analysis?.worktreeDir || latest.fix?.worktreeDir || latest.fix?.branch) &&
          (force || !latest.worktreesCleanedAt || retryMergedBranch)
        )
          await cleanupClosedPrLocked(key);
      });
    }
  };

  /**
   * Coalesce a full refresh without losing an explicit force request.
   * While one pass is running, at most one follow-up pass is queued; any force
   * requested in the meantime is folded into that follow-up.
   */
  const refreshAll = (force = false): Promise<void> => {
    if (disposed) return Promise.reject(new Error('pr-tracker runtime is disposed'));
    refreshPending = true;
    refreshPendingForce ||= force;
    if (!refreshCycle) {
      refreshCycle = (async () => {
        let failed = false;
        let firstError: unknown;
        try {
          while (refreshPending && !disposed) {
            const effectiveForce = refreshPendingForce;
            refreshPending = false;
            refreshPendingForce = false;
            try {
              if (!disposed) await refreshAllLocked(effectiveForce);
            } catch (error) {
              if (!disposed) {
                console.warn('[dsh-pr-tracker] refresh failed:', messageOf(error));
                if (!failed) {
                  failed = true;
                  firstError = error;
                }
              }
            }
          }
        } finally {
          refreshCycle = null;
        }
        if (failed) throw firstError;
      })();
    }
    return refreshCycle;
  };
  const pollOnce = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (pollRun) return pollRun;
    const run = (async () => {
      try {
        await ensureLoaded();
        await sweepOrphanWorktrees();
        // Go through the coalescing gateway so a timer tick can never start a
        // second refresh pass beside an explicit user refresh.
        if (!disposed && isConfigured() && isWithinPollWindow(new Date(), currentConfig.pollWindowStart, currentConfig.pollWindowEnd)) await refreshAll(false);
      } catch (error) {
        if (!disposed) console.warn('[dsh-pr-tracker] poll failed:', messageOf(error));
      }
    })();
    const tracked = run.finally(() => {
      if (pollRun === tracked) pollRun = null;
    });
    pollRun = tracked;
    return tracked;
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
          throw new Error(`分析模型不可用：${messageOf(error)}`, { cause: error });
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
  const viewState = (key?: string) =>
    stateQueue.run(async () => {
      const pr = key ? findLivePr(key) : undefined;
      return {
        found: !key || Boolean(pr),
        pr: pr ? detailPr(pr) : null,
        state: snapshotState()
      };
    });
  // Routes validate and do slow work outside stateQueue. Every state change is
  // committed in a short transaction; per-PR mutations are serialized by prLocks.
  const handleRequest = createRequestHandler({
    apiPath: API_PATH,
    dataDir: DATA_DIR,
    configFile: CONFIG_FILE,
    currentConfig,
    stateQueue,
    configQueue,
    prLocks,
    resourceQueue,
    analysisJobs,
    notifications,
    ensureLoaded,
    snapshotState,
    publicConfig,
    applyRuntimeConfig,
    validateConfigInput,
    normalizeRuntimeConfig,
    isConfigured,
    pollOnce,
    viewState,
    readPrSnapshot,
    ensurePrLocalPath,
    findLivePr,
    touch,
    detailPr,
    resolveRepoPath,
    refreshPrLocked,
    pullCommentsLocked,
    syncPrKey,
    refreshAll,
    createPrRecord,
    ensureNotify,
    ensureAnalysis,
    ensureFix,
    prKeys: () => state.prs.map(pr => pr.key),
    insertPrIfAbsent: async pr => {
      const existing = findLivePr(pr.key);
      if (existing) return { pr: detailPr(existing), state: snapshotState() };
      state.prs.push(pr);
      await touch();
      return null;
    },
    rollbackPendingPr: async pr => {
      const index = state.prs.indexOf(pr);
      if (index >= 0) state.prs.splice(index, 1);
      await touch();
      return snapshotState();
    },
    removePrForDeletion: async key => {
      const index = state.prs.findIndex(item => item.key === key);
      if (index < 0) return null;
      // Invalidate before any await: a cancelled analysis must never commit back
      // into state, even if a stale session poll is still resolving.
      const activeJob = analysisJobs.get(key);
      let sessionId = '';
      if (activeJob) {
        activeJob.controller.abort();
        analysisJobs.delete(key);
        sessionId = activeJob.sessionId || '';
      }
      const [removed] = state.prs.splice(index, 1);
      notifications.resetReady({ key });
      invalidateNotifyAttempts(key);
      await touch();
      return { removed: structuredClone(removed), sessionId };
    },
    maybeStartAnalysis,
    invalidateNotifyAttempts,
    reviewNotificationFingerprint,
    normalizeFix,
    parsePrRef,
    deleteLocalResources,
    cleanupFixWorktree,
    cleanupAnalysisWorktree,
    ensureWorkspaceForRepo,
    prepareFixWorktree,
    installWorktreeDependencies,
    buildFixPrompt,
    startFixSession,
    cancelSession: sessionId => ctx.sessionController.cancel({ sessionId })
  });
  // API requests never hold the global state lock across network, Git, install,
  // model or session work. Short state transactions and per-PR locks provide
  // ordering; the shared resource queue guards worktree mutations.
  const handleApi = async (req: any, res: any): Promise<void> => {
    if (disposed) {
      try {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'PR tracker is shutting down' }));
      } catch {
        /* response already closed */
      }
      return;
    }
    // Track the outer promise, including errors in the response fallback, so
    // shutdown never closes SQLite beneath a request that already entered.
    const request = (async () => {
      try {
        await handleRequest(req, res);
      } catch (error) {
        if (!res.headersSent) {
          try {
            res.writeHead(disposed ? 503 : 500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            res.end(JSON.stringify({ ok: false, error: messageOf(error) }));
          } catch {
            /* response already closed */
          }
        }
      }
    })();
    track(request);
    await request;
  };
  const pendingSessionCalls = new Map<string, Map<string, any>>(),
    handledCreationCalls = new Set<string>();
  const logListener = (stage: string, details: any = {}): void => {
    const entry = JSON.stringify({ time: new Date().toISOString(), stage, ...details });
    const write: Promise<void> = fsp
      .mkdir(DATA_DIR, { recursive: true })
      .then(() => fsp.appendFile(path.join(DATA_DIR, 'listener.jsonl'), `${entry}\n`, 'utf8'))
      .catch(error => console.warn('[dsh-pr-tracker] listener diagnostic failed:', messageOf(error)));
    diagnosticWrites.add(write);
    void write.finally(() => diagnosticWrites.delete(write));
  };
  const recordObservedToolResult = async (sessionId: string, observed: any, source: string): Promise<void> => {
    let handledKey = '';
    try {
      if (disposed) return;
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
      const { configured, known } = await stateQueue.run(async () => ({
        configured: isConfigured(),
        known: state.prs.map(pr => ({
          key: pr.key,
          cwd: String(pr.cwd || ''),
          repoPath: String(pr.repoPath || ''),
          title: String(pr.title || '')
        }))
      }));
      if (!configured) {
        logListener('skipped-unconfigured', ids);
        return;
      }
      const knownByKey = new Map(known.map(item => [item.key, item]));
      const args = asRecord(observed.args),
        workdir = typeof args.workdir === 'string' ? args.workdir : typeof args.cwd === 'string' ? args.cwd : '';
      const base = await sessionCwd(sessionId),
        resolved = workdir ? (path.isAbsolute(workdir) ? workdir : base ? path.resolve(base, workdir) : '') : '';
      const cwd = resolved || base,
        now = new Date().toISOString();
      type ObservedCreate = {
        create: any;
        cwd: string;
        repoPath: string;
        title: string;
      };
      const updates: ObservedCreate[] = [];
      // Path lookup performs Git and filesystem I/O. It only reads the snapshot
      // and the config above; no live PR record is mutated outside a transaction.
      for (const create of creates) {
        const existing = knownByKey.get(create.key);
        if (!existing) {
          const repoPath = await resolveRepoPath(create, cwd);
          updates.push({ create, cwd, repoPath, title: create.title || `PR #${create.number}` });
        } else {
          const repoPath = existing.repoPath || (await resolveRepoPath(create, existing.cwd || cwd));
          updates.push({
            create,
            cwd: existing.cwd || cwd,
            repoPath,
            title: existing.title || create.title || `PR #${create.number}`
          });
        }
      }
      const changed = await stateQueue.run(async () => {
        if (disposed) return false;
        let didChange = false;
        for (const { create, cwd: targetCwd, repoPath, title } of updates) {
          const pr = findLivePr(create.key);
          if (!pr) {
            state.prs.push(createPrRecord(create, { title, state: 'open', author: '', cwd: targetCwd, repoPath, createdAt: now, recordedAt: now }, now));
            didChange = true;
            continue;
          }
          if (!pr.cwd && targetCwd) {
            pr.cwd = targetCwd;
            didChange = true;
          }
          if (!pr.repoPath && repoPath) {
            pr.repoPath = repoPath;
            didChange = true;
          }
          if (create.title && !pr.title) {
            pr.title = create.title;
            didChange = true;
          }
        }
        if (didChange) await touch();
        return didChange;
      });
      if (changed) {
        logListener('recorded', { ...ids, keys: creates.map((item: any) => item.key) });
        // A completed create often appears in a list a moment after the CLI
        // returns. The coalescing refresh ignores this timer if already disposed.
        if (!postCreateRefreshTimer)
          postCreateRefreshTimer = setTimeout(() => {
            postCreateRefreshTimer = null;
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
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      disposed = true;
      refreshPending = false;
      refreshPendingForce = false;
      if (postCreateRefreshTimer) {
        clearTimeout(postCreateRefreshTimer);
        postCreateRefreshTimer = null;
      }
      restartPollTimer = null;
      if (pollTimerDispose) {
        try {
          pollTimerDispose();
        } catch {
          /* ignore */
        }
        pollTimerDispose = null;
      }
      // Invalidate every analysis job before aborting it. The waiters and the
      // cancelled-job commit path both observe the cleared map.
      const jobs = [...analysisJobs.values()];
      analysisJobs.clear();
      for (const job of jobs) job.controller.abort();
      await Promise.allSettled(
        jobs
          .filter(job => job.sessionId)
          .map(job =>
            ctx.sessionController.cancel({ sessionId: job.sessionId }).catch((error: unknown) => {
              console.warn('[dsh-pr-tracker] shutdown session cancel failed:', messageOf(error));
            })
          )
      );

      const settle = async (tasks: Array<Promise<unknown> | null | undefined>): Promise<void> => {
        await Promise.allSettled(tasks.filter((task): task is Promise<unknown> => Boolean(task)));
      };
      // Work admitted before disposed was set may still commit state, schedule
      // notifications, or refresh. Let it finish while SQLite is still open.
      await settle(jobs.map(job => job.promise));
      for (;;) {
        const pending = [pollRun, refreshCycle, ...inFlight, ...notifications.pending(), ...diagnosticWrites].filter((task): task is Promise<unknown> => Boolean(task));
        if (pending.length === 0) break;
        await settle(pending);
      }
      await stateQueue.run(async () => {});
      await persistChain;
      if (store) {
        store.close();
        store = null;
      }
    })();
    return shutdownPromise;
  };
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: API_PATH, handler: handleApi }), 'dsh-pr-tracker: web api');
  ctx.effect(
    () =>
      ctx.on('tools/result', (exec: any, result: any) => {
        void track(onToolResult(exec, result).catch(error => logListener('listener-error', { source: 'tools/result', error: messageOf(error) })));
      }),
    'dsh-pr-tracker: tool create detection'
  );
  ctx.effect(
    () =>
      ctx.on('session/event', (session: any, event: any) => {
        void track(onSessionEvent(session, event).catch(error => logListener('listener-error', { source: 'session/event', sessionId: String(session?.id || ''), error: messageOf(error) })));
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
  // Registered last, so timers and listeners begin tearing down first. The
  // idempotent promise keeps SQLite open until every admitted task is settled.
  ctx.effect(() => () => shutdown().catch(error => console.warn('[dsh-pr-tracker] shutdown failed:', messageOf(error))), 'dsh-pr-tracker: ordered shutdown');
}
