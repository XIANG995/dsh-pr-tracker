/**
 * HTTP boundary for the tracker API. This module parses requests, invokes
 * application operations supplied by the runtime, and writes responses. It
 * owns no background state; all persistence and task coordination stay behind
 * the injected operations.
 */
import fsp from 'node:fs/promises';
import type { RuntimeConfig } from '../config.js';
import type { SerialQueue } from '../shared/serial-queue.js';
import type { KeyedLock } from '../shared/keyed-lock.js';
import { readBody } from '../http.js';
import { messageOf } from '../shared/util.js';
import type { Pr } from '../types.js';
import type { NotificationService } from '../application/notification-service.js';
import type { AnalysisRunTransaction } from '../storage/analysis-history.js';

type SyncResult = { live: boolean; ok: boolean; error?: string };
type View = { found: boolean; pr: any; state: any };

export interface RequestHandlerDependencies {
  apiPath: string;
  dataDir: string;
  configFile: string;
  currentConfig: RuntimeConfig;
  stateQueue: SerialQueue;
  configQueue: SerialQueue;
  prLocks: KeyedLock;
  resourceQueue: SerialQueue;
  analysisJobs: Map<string, { controller: AbortController; sessionId?: string }>;
  notifications: NotificationService;

  ensureLoaded(): Promise<void>;
  snapshotState(): any;
  publicConfig(): any;
  applyRuntimeConfig(raw: unknown): void;
  validateConfigInput(body: any): Promise<any>;
  normalizeRuntimeConfig(raw: unknown, previous?: RuntimeConfig): RuntimeConfig;
  isConfigured(): boolean;
  pollOnce(): Promise<void>;
  viewState(key?: string): Promise<View>;
  readPrSnapshot(key: string): Promise<Pr | null>;
  ensurePrLocalPath(pr: Pr): Promise<string>;
  findLivePr(key: string): Pr | undefined;
  touch(analysisRun?: AnalysisRunTransaction): Promise<void>;
  detailPr(pr: Pr): any;
  resolveRepoPath(ref: any, cwd: string): Promise<string>;
  refreshPrLocked(key: string): Promise<SyncResult>;
  pullCommentsLocked(key: string): Promise<SyncResult>;
  syncPrKey(key: string, options: { refresh?: boolean; pull?: boolean }): Promise<SyncResult>;
  refreshAll(force: boolean): Promise<void>;
  createPrRecord: typeof import('../config.js').createPrRecord;
  ensureNotify: (pr: Pr) => NonNullable<Pr['notify']>;
  ensureAnalysis: (pr: Pr) => NonNullable<Pr['analysis']>;
  ensureFix: (pr: Pr) => any;
  prKeys(): string[];
  insertPrIfAbsent(pr: Pr): Promise<{ pr: any; state: any } | null>;
  rollbackPendingPr(pr: Pr): Promise<any>;
  removePrForDeletion(key: string): Promise<{ removed: Pr; sessionId: string } | null>;
  maybeStartAnalysis(pr: Pr, options?: any): AnalysisRunTransaction | undefined;
  invalidateNotifyAttempts(key: string, kind?: 'review'): void;
  reviewNotificationFingerprint: typeof import('../core.js').reviewNotificationFingerprint;
  normalizeFix: typeof import('../config.js').normalizeFix;
  parsePrRef: typeof import('../core.js').parsePrRef;
  deleteLocalResources: typeof import('../adapters/git.js').deleteLocalResources;
  cleanupFixWorktree: typeof import('../adapters/git.js').cleanupFixWorktree;
  cleanupAnalysisWorktree: typeof import('../adapters/git.js').cleanupAnalysisWorktree;
  ensureWorkspaceForRepo(pr: Pr | null, repoPath: string): Promise<{ id: string; path: string }>;
  prepareFixWorktree: typeof import('../adapters/git.js').prepareFixWorktree;
  installWorktreeDependencies: typeof import('../adapters/git.js').installWorktreeDependencies;
  buildFixPrompt: typeof import('../core.js').buildFixPrompt;
  startFixSession(pr: Pr, prompt: string, workspace: { id?: string; path: string }): Promise<any>;
  cancelSession(sessionId: string): Promise<any>;
}

export function createRequestHandler(deps: RequestHandlerDependencies): (req: any, res: any) => Promise<void> {
  const {
    apiPath: API_PATH,
    dataDir: DATA_DIR,
    configFile: CONFIG_FILE,
    currentConfig,
    stateQueue,
    configQueue,
    prLocks,
    resourceQueue,
    analysisJobs,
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
    prKeys,
    insertPrIfAbsent,
    rollbackPendingPr,
    removePrForDeletion,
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
    cancelSession
  } = deps;
  return async function handleRequest(req: any, res: any): Promise<void> {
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
      if (req.method === 'GET' && route === '/state') {
        const state = await stateQueue.run(async () => snapshotState());
        return send(200, { ok: true, state });
      }
      if (req.method === 'GET' && route === '/config') {
        const config = await stateQueue.run(async () => publicConfig());
        return send(200, { ok: true, config });
      }
      if (req.method === 'GET' && route === '/pr') {
        const key = url.searchParams.get('key') || '';
        const pr = await stateQueue.run(async () => {
          const current = findLivePr(key);
          if (!current) return null;
          let changed = false;
          for (const comment of current.comments || [])
            if (comment.isNew) {
              comment.isNew = false;
              changed = true;
            }
          if (changed) await touch();
          return detailPr(current);
        });
        if (!pr) return send(404, { ok: false, error: '未找到该 PR' });
        return send(200, { ok: true, pr });
      }
      if (req.method !== 'POST') return send(404, { ok: false, error: 'Not found' });
      const body = await readBody(req),
        key = typeof body?.key === 'string' ? body.key : '';
      if (route === '/config') {
        await configQueue.run(async () => {
          const base = await stateQueue.run(async () => publicConfig());
          const next = await validateConfigInput(body),
            merged = normalizeRuntimeConfig({ ...base, ...next }, currentConfig);
          await fsp.mkdir(DATA_DIR, { recursive: true });
          await fsp.writeFile(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
          const keys = await stateQueue.run(async () => {
            applyRuntimeConfig(merged);
            return prKeys();
          });
          // Re-resolve only missing/stale paths, under each PR's own lock so
          // a concurrent refresh of another PR is never overwritten.
          for (const prKey of keys) {
            await prLocks.run(prKey, async () => {
              const snapshot = await readPrSnapshot(prKey);
              if (!snapshot) return;
              await ensurePrLocalPath(snapshot);
              await stateQueue.run(async () => {
                const live = findLivePr(prKey);
                if (!live) return;
                if (snapshot.repoPath) live.repoPath = snapshot.repoPath;
                if (snapshot.cwd) live.cwd = snapshot.cwd;
              });
            });
          }
          await stateQueue.run(() => touch());
        });
        const view = await viewState();
        if (isConfigured()) void pollOnce();
        return send(200, { ok: true, config: await stateQueue.run(async () => publicConfig()), state: view.state });
      }
      if (!isConfigured()) return send(409, { ok: false, error: '请先点击列表页“配置”，设置本地仓库根目录后再使用插件' });
      if (route === '/add') {
        const ref = parsePrRef(body?.input);
        if (!ref) return send(400, { ok: false, error: '请输入 GitCode PR 链接，例如 https://gitcode.com/owner/repo/pull/123，或 owner/repo#123' });
        const outcome = await prLocks.run(ref.key, async () => {
          const before = await viewState(ref.key);
          if (before.pr) return { status: 200, payload: { ok: true, existing: true, pr: before.pr, state: before.state } };
          const now = new Date().toISOString(),
            repoPath = await resolveRepoPath(ref, ''),
            pr = createPrRecord(ref, { title: `PR #${ref.number}`, state: 'unknown', author: '', cwd: repoPath, repoPath, createdAt: now }, now);
          const raced = await stateQueue.run(async () => {
            const existing = findLivePr(ref.key);
            if (existing) return { pr: detailPr(existing), state: snapshotState() };
            return insertPrIfAbsent(pr);
          });
          if (raced) return { status: 200, payload: { ok: true, existing: true, pr: raced.pr, state: raced.state } };
          const refreshed = await refreshPrLocked(ref.key);
          if (!refreshed.live || !refreshed.ok) {
            // Only this add owns the pending record while prLocks is held, but
            // re-check its identity before rolling back to be defensive.
            const after = await stateQueue.run(async () => {
              return rollbackPendingPr(pr);
            });
            return { status: 502, payload: { ok: false, error: refreshed.error || '无法获取 PR 信息，请检查链接和 gitcode 登录状态', state: after } };
          }
          await pullCommentsLocked(ref.key);
          const after = await viewState(ref.key);
          const current = after.pr;
          return {
            status: after.pr ? 200 : 404,
            payload: after.pr
              ? { ok: true, pr: after.pr, state: after.state, warning: current?.commentsError || current?.pipelineError || current?.error || '' }
              : { ok: false, error: '该 PR 已被删除', state: after.state }
          };
        });
        return send(outcome.status, outcome.payload);
      }
      if (route === '/refresh' || route === '/pull') {
        if (route === '/refresh' && !key) {
          await refreshAll(true);
          const view = await viewState();
          return send(200, { ok: true, state: view.state });
        }
        const result = route === '/pull' ? await syncPrKey(key, { refresh: false, pull: true }) : await syncPrKey(key, { refresh: true, pull: true });
        const view = await viewState(key);
        if (!result.live || !view.pr) return send(404, { ok: false, error: '未找到该 PR', state: view.state });
        if (route === '/pull')
          return send(result.ok ? 200 : 502, { ok: result.ok, error: result.ok ? undefined : result.error || '获取检视意见失败', pr: view.pr, state: view.state });
        return send(200, { ok: true, pr: view.pr, state: view.state, warning: view.pr.error || view.pr.commentsError || view.pr.pipelineError || '' });
      }
      if (route === '/decision') {
        const outcome = await stateQueue.run(async () => {
          const pr = findLivePr(key),
            comment = pr?.comments?.find((item: any) => item.id === String(body?.commentId));
          if (!pr || !comment) return null;
          comment.decision = body?.decision === 'needs-fix' && !comment.resolved ? 'needs-fix' : 'ignored';
          comment.manualDecision = true;
          // Manual decisions update local state only (no Feishu send) and advance the read fingerprint so the next poll does not catch up.
          ensureNotify(pr).review.fingerprint = reviewNotificationFingerprint(pr);
          invalidateNotifyAttempts(key, 'review');
          await touch();
          return { ok: true, pr: detailPr(pr), state: snapshotState() };
        });
        if (!outcome) return send(404, { ok: false, error: '未找到该检视意见' });
        return send(200, outcome);
      }
      if (route === '/analyze') {
        const outcome = await prLocks.run(key, async () => {
          const snapshot = await readPrSnapshot(key);
          if (!snapshot) return null;
          await ensurePrLocalPath(snapshot);
          return stateQueue.run(async () => {
            const pr = findLivePr(key);
            if (!pr) return null;
            if (snapshot.repoPath) pr.repoPath = snapshot.repoPath;
            if (snapshot.cwd) pr.cwd = snapshot.cwd;
            const analysisRun = maybeStartAnalysis(pr, { force: true });
            await touch(analysisRun);
            return { ok: true, pr: detailPr(pr), state: snapshotState() };
          });
        });
        if (!outcome) return send(404, { ok: false, error: '未找到该 PR' });
        return send(200, outcome);
      }
      if (route === '/delete-local') {
        const kind = body?.kind === 'analysis' || body?.kind === 'fix' ? body.kind : null;
        if (!kind) return send(400, { ok: false, error: '删除类型必须是 analysis 或 fix' });
        const outcome = await prLocks.run(key, async () => {
          const snapshot = await readPrSnapshot(key);
          if (!snapshot) return null;
          if (kind === 'analysis' && (analysisJobs.has(key) || snapshot.analysis?.status === 'running')) {
            return {
              status: 409,
              payload: {
                ok: false,
                error: '分析任务仍在运行，无法删除分析目录',
                removedWorktree: false,
                removedBranch: false,
                changedFiles: 0,
                extraCommits: 0,
                branch: '',
                pr: detailPr(snapshot),
                state: await stateQueue.run(async () => snapshotState())
              }
            };
          }
          const working = structuredClone(snapshot),
            before = JSON.stringify(working);
          const result = await resourceQueue.run(() => deleteLocalResources(working, kind, { force: Boolean(body?.force) }));
          if (JSON.stringify(working) !== before) {
            await stateQueue.run(async () => {
              const pr = findLivePr(key);
              if (!pr) return;
              if (kind === 'analysis') {
                if (working.analysis) ensureAnalysis(pr).worktreeDir = working.analysis.worktreeDir || '';
                else if (pr.analysis) pr.analysis.worktreeDir = '';
              } else pr.fix = normalizeFix(working.fix);
              pr.cleanupWarning = working.cleanupWarning || '';
              await touch();
            });
          }
          const view = await viewState(key);
          if (!view.pr) return { status: 404, payload: { ok: false, error: '该 PR 已被删除', state: view.state } };
          const status = result.ok ? 200 : result.requiresConfirmation ? 409 : result.error?.includes('仍在运行') ? 409 : 400;
          return { status, payload: { ...result, pr: view.pr, state: view.state } };
        });
        if (!outcome) return send(404, { ok: false, error: '未找到该 PR' });
        return send(outcome.status, outcome.payload);
      }
      if (route === '/delete') {
        const removed = await prLocks.run(key, async () => {
          const gone = await stateQueue.run(async () => removePrForDeletion(key));
          if (!gone) return null;
          const warnings: string[] = [];
          const cleanup = resourceQueue.run(async () => {
            if (!gone.removed.repoPath) return;
            try {
              const fix = normalizeFix(gone.removed.fix);
              if (fix.worktreeDir) {
                const result = await cleanupFixWorktree(gone.removed.repoPath, fix);
                if (result.warning) warnings.push(result.warning);
                if (result.kept && !result.warning) warnings.push(`修复工作区已保留：${fix.worktreeDir}`);
              }
              const analysisDir = gone.removed.analysis?.worktreeDir || '';
              if (analysisDir) {
                try {
                  await cleanupAnalysisWorktree(gone.removed.repoPath, analysisDir);
                } catch (error) {
                  warnings.push(`清理分析工作区失败：${messageOf(error)}`);
                }
              }
            } catch (error) {
              warnings.push(`清理 worktree 失败：${messageOf(error)}`);
            }
          });
          const cancel = gone.sessionId
            ? Promise.resolve()
                .then(() => cancelSession(gone.sessionId))
                .catch(() => {
                  /* deleting a PR must not fail because its session already disappeared */
                })
            : Promise.resolve();
          await Promise.all([cleanup, cancel]);
          const view = await viewState();
          return { ok: true, state: view.state, warnings };
        });
        if (!removed) return send(404, { ok: false, error: '未找到该 PR' });
        return send(200, removed);
      }
      if (route === '/fix') {
        const outcome = await prLocks.run(key, async () => {
          const snapshot = await readPrSnapshot(key);
          if (!snapshot) return { status: 404, payload: { ok: false, error: '未找到该 PR' } };
          await ensurePrLocalPath(snapshot);
          const local = await stateQueue.run(async () => {
            const pr = findLivePr(key);
            if (!pr) return null;
            if (snapshot.repoPath) pr.repoPath = snapshot.repoPath;
            if (snapshot.cwd) pr.cwd = snapshot.cwd;
            await touch();
            return structuredClone(pr);
          });
          if (!local) return { status: 404, payload: { ok: false, error: '未找到该 PR' } };
          const requestedIds = Array.isArray(body?.commentIds) ? body.commentIds.map(String) : [];
          const selected = (local.comments || []).filter((comment: any) => comment.isAi && comment.decision === 'needs-fix' && (requestedIds.length === 0 || requestedIds.includes(comment.id)));
          if (selected.length === 0) return { status: 400, payload: { ok: false, error: '没有标记为需修改的 AI 检视意见' } };
          const repoPath = local.repoPath || local.cwd || '';
          if (!repoPath) return { status: 400, payload: { ok: false, error: '该 PR 未找到本地代码目录，请检查列表页“配置”中的本地仓库根目录和目录模板' } };
          if (ensureAnalysis(local).status === 'running' || analysisJobs.has(key))
            return { status: 409, payload: { ok: false, error: '该 PR 的分析正在进行，请等待分析完成后修复' } };
          let workspace: { id: string; path: string }, fixInfo: any, installMode = '';
          try {
            // Preparation + metadata publish are ordered against sweep/cleanup
            // on the resource queue. Only this PR's work is blocked by prLocks.
            const prepared = await resourceQueue.run(async () => {
              const ws = await ensureWorkspaceForRepo(local, repoPath);
              local.workspaceDir = ws.path;
              const info = await prepareFixWorktree(local, repoPath, ws.path);
              // Choose the policy for this fix only once the worktree is ready.
              // Metadata, installation and the prompt must agree even if the
              // global setting changes while preparation is in flight.
              installMode = currentConfig.installDependencies;
              const previousFix = normalizeFix(local.fix);
              const nextFix = normalizeFix({
                ...previousFix,
                worktreeDir: info.dir,
                branch: info.branch || previousFix.branch,
                sourceBranch: local.branch || previousFix.sourceBranch,
                sourceRepo: local.headRepo || local.repo || previousFix.sourceRepo,
                remote: info.remote || previousFix.remote,
                baseCommit: info.commit || previousFix.baseCommit,
                branchBase: info.newBranch ? info.commit : previousFix.branchBase || '',
                stale: Boolean(info.stale),
                dirty: Boolean(info.dirty),
                reusedWorktree: Boolean(info.reused),
                usedLatest: Boolean(info.usedLatest),
                installMode,
                installError: '',
                startedAt: new Date().toISOString()
              });
              local.fix = nextFix;
              await stateQueue.run(async () => {
                const pr = findLivePr(key);
                if (!pr) return;
                pr.workspaceDir = ws.path;
                pr.fix = nextFix;
                await touch();
              });
              return { workspace: ws, fixInfo: info, fix: nextFix };
            });
            workspace = prepared.workspace;
            fixInfo = prepared.fixInfo;
          } catch (error) {
            return { status: 500, payload: { ok: false, error: messageOf(error) } };
          }
          const workingFix = normalizeFix(local.fix);
          if (installMode === 'before-fix') {
            try {
              const install = await installWorktreeDependencies(fixInfo.dir);
              workingFix.installCommand = install.command || '';
              workingFix.installError = '';
              await stateQueue.run(async () => {
                const pr = findLivePr(key);
                if (!pr) return;
                ensureFix(pr).installCommand = workingFix.installCommand;
                workingFix.installError = '';
                await touch();
              });
            } catch (error) {
              const installError = messageOf(error);
              workingFix.installError = installError;
              await stateQueue.run(async () => {
                const pr = findLivePr(key);
                if (!pr) return;
                ensureFix(pr).installError = installError;
                await touch();
              });
              const view = await viewState(key);
              if (!view.pr) return { status: 404, payload: { ok: false, error: '该 PR 已被删除', state: view.state } };
              return { status: 500, payload: { ok: false, error: installError, pr: view.pr, state: view.state } };
            }
          }
          local.fix = workingFix;
          const prompt = buildFixPrompt({
            pr: local,
            comments: selected,
            cwd: workspace.path,
            repoPath,
            workspaceDir: workspace.path,
            fixWorktreeDir: workingFix.worktreeDir,
            localBranch: workingFix.branch,
            sourceRepo: workingFix.sourceRepo,
            sourceBranch: workingFix.sourceBranch,
            headCommit: workingFix.baseCommit,
            installDependencies: installMode
          });
          const result = await startFixSession(local, prompt, workspace);
          if (result.sessionId) workingFix.sessionId = result.sessionId;
          await stateQueue.run(async () => {
            const pr = findLivePr(key);
            if (!pr) return;
            if (result.sessionId) ensureFix(pr).sessionId = result.sessionId;
            await touch();
          });
          const view = await viewState(key);
          if (!view.pr) return { status: 404, payload: { ok: false, error: '该 PR 已被删除', state: view.state } };
          if (!result.ok)
            return {
              status: 500,
              payload: { ok: false, error: result.error, sessionId: result.sessionId || undefined, pr: view.pr, state: view.state }
            };
          return {
            status: 200,
            payload: {
              ok: true,
              sessionId: result.sessionId,
              reusedSession: Boolean(result.reusedSession),
              workspaceDir: workspace.path,
              fix: { ...workingFix },
              pr: view.pr,
              state: view.state
            }
          };
        });
        return send(outcome.status, outcome.payload);
      }
      return send(404, { ok: false, error: 'Not found' });
    } catch (error) {
      send(500, { ok: false, error: messageOf(error) });
    }
  };
}
