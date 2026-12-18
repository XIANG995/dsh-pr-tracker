import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  aiCommentsFingerprint,
  assistantTextFromRecords,
  attachFileLinks,
  buildAnalysisPrompt,
  buildLarkSendArgs,
  buildPipelineFeishuCard,
  buildReviewFeishuCard,
  buildFixPrompt,
  expandPathTemplate,
  extractAnalysisFromRecords,
  extractFeishuUserId,
  extractOwnedOpenPrs,
  extractPrCreates,
  extractPrObject,
  filterWorktreeStatus,
  fixBranchName,
  findArrayWith,
  isPrMergeable,
  isReviewComment,
  needsFixComments,
  normalizeAnalysis,
  normalizeComment,
  normalizePathTemplates,
  normalizePr,
  normalizeRun,
  parseGitCodeLogin,
  parseLarkSendResult,
  parseJsonLoose,
  parsePrRef,
  pipelineNotificationFingerprint,
  reviewNotificationFingerprint,
  summarizePipeline,
  summarizePipelineForHead,
  syncAnalysisDecisions,
  validatePathTemplate,
  worktreeDirName,
} from './lib/core.js';
import { openStore } from './lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const DB_FILE = path.join(DATA_DIR, 'pr-tracker.db');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const API_PATH = '/pr-tracker/api';
const COMMAND = process.platform === 'win32' ? 'gitcode.exe' : 'gitcode';
const GIT = process.platform === 'win32' ? 'git.exe' : 'git';
const ANALYSIS_SOURCE_VERSION = 'source-worktree-v2';

function analysisFingerprint(comments) {
  return `${aiCommentsFingerprint(comments || [])}|${ANALYSIS_SOURCE_VERSION}`;
}

export const inject = ['webServer', 'timer', 'sessionController', 'workspaceRegistry', 'tools', 'agents', 'llm'];

export function apply(ctx, config) {
  const baseConfig = normalizeRuntimeConfig(config);
  const currentConfig = { ...baseConfig, localPathTemplates: [...baseConfig.localPathTemplates] };
  const isConfigured = () => Boolean(String(currentConfig.localRepoRoot || '').trim());
  const feishu = normalizeFeishuConfig(config?.feishu);
  const state = { prs: [], authError: '', updatedAt: '' };
  let loadPromise = null;
  let refreshing = null;
  let persistChain = Promise.resolve();
  const analysisJobs = new Map();
  let analysisChain = Promise.resolve();
  const notifyJobs = new Map();
  let larkUserIdCache = '';
  let larkBinary = null;
  let gitCodeLogin = '';
  let configLoadPromise = null;
  let pollTimerDispose = null;
  let restartPollTimer = null;
  let store = null;

  const ensureStore = () => {
    if (!store) store = openStore(DB_FILE);
    return store;
  };

  const publicConfig = () => ({
    localRepoRoot: currentConfig.localRepoRoot,
    localPathTemplates: [...currentConfig.localPathTemplates],
    pollIntervalSeconds: currentConfig.pollIntervalSeconds,
    autoAnalysis: currentConfig.autoAnalysis,
    analysisTimeoutSeconds: currentConfig.analysisTimeoutSeconds,
    analysisModel: currentConfig.analysisModel ? { ...currentConfig.analysisModel } : null,
    installDependencies: currentConfig.installDependencies,
  });

  const applyRuntimeConfig = (raw) => {
    const next = normalizeRuntimeConfig(raw, currentConfig);
    currentConfig.localRepoRoot = next.localRepoRoot;
    currentConfig.localPathTemplates = [...next.localPathTemplates];
    currentConfig.pollIntervalSeconds = next.pollIntervalSeconds;
    currentConfig.autoAnalysis = next.autoAnalysis;
    currentConfig.analysisTimeoutSeconds = next.analysisTimeoutSeconds;
    currentConfig.analysisModel = next.analysisModel ? { ...next.analysisModel } : null;
    currentConfig.installDependencies = next.installDependencies;
    if (restartPollTimer) restartPollTimer();
  };

  const ensureConfigLoaded = () => {
    if (!configLoadPromise) {
      configLoadPromise = (async () => {
        try {
          const text = await fsp.readFile(CONFIG_FILE, 'utf8');
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) applyRuntimeConfig(parsed);
        } catch (error) {
          if (error?.code !== 'ENOENT') console.warn('[dsh-pr-tracker] load config failed:', messageOf(error));
        }
      })();
    }
    return configLoadPromise;
  };

  const ensureLoaded = () => {
    if (!loadPromise) {
      loadPromise = (async () => {
        await ensureConfigLoaded();
        const db = ensureStore();
        let loaded = db.loadState();
        const migrated = db.getMeta('jsonMigrationDone') === '1';
        let shouldCleanupJson = migrated;
        if (!migrated) {
          let migrationOk = true;
          // One-time migration: only import legacy JSON when the database has no PR rows.
          if (db.count('prs') === 0) {
            try {
              const text = await fsp.readFile(STATE_FILE, 'utf8');
              const parsed = JSON.parse(text);
              const legacyPrs = Array.isArray(parsed?.prs) ? parsed.prs : [];
              for (const item of legacyPrs) {
                if (Array.isArray(item?.comments) && item.comments.length > 0) continue;
                try {
                  const owner = String(item?.owner || String(item?.repo || '').split('/')[0] || '');
                  const repoName = String(item?.repoName || String(item?.repo || '').split('/')[1] || '');
                  const file = path.join(DATA_DIR, `${owner}__${repoName}__pr${item?.number}.json`);
                  const commentsParsed = JSON.parse(await fsp.readFile(file, 'utf8'));
                  if (Array.isArray(commentsParsed?.comments) && commentsParsed.comments.length > 0) {
                    item.comments = commentsParsed.comments;
                    item.commentsFile = file;
                  }
                } catch {
                  // comments export file is optional
                }
              }
              loaded = {
                prs: legacyPrs,
                authError: typeof parsed?.authError === 'string' ? parsed.authError : '',
                updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
              };
              loaded.prs = loaded.prs.map(normalizeStoredPr);
              db.saveState(loaded);
            } catch (error) {
              if (error?.code !== 'ENOENT') {
                migrationOk = false;
                console.warn('[dsh-pr-tracker] migrate state failed:', messageOf(error));
              }
            }
          }
          if (migrationOk) {
            db.setMeta('jsonMigrationDone', '1');
            shouldCleanupJson = true;
          }
          loaded = db.loadState();
        }
        if (shouldCleanupJson) await cleanupLegacyJsonFiles();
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
      })();
    }
    return loadPromise;
  };

  const persist = () => {
    persistChain = persistChain
      .then(async () => {
        ensureStore().saveState(
          { prs: state.prs, authError: state.authError, updatedAt: state.updatedAt },
        );
      })
      .catch((error) => console.warn('[dsh-pr-tracker] save state failed:', messageOf(error)));
    return persistChain;
  };

  const sessionCwd = async (sessionId) => {
    if (!sessionId) return '';
    try {
      const result = await ctx.sessionController.list({}, AbortSignal.timeout(5000));
      const items = result?.items ?? result?.sessions ?? (Array.isArray(result) ? result : []);
      const found = items.find((item) => item?.sessionId === sessionId || item?.id === sessionId);
      return found?.cwd || '';
    } catch {
      return '';
    }
  };

  const readGitOrigin = async (dir) => {
    try {
      const gitPath = path.join(dir, '.git');
      const gitStat = await fsp.lstat(gitPath);
      let configPath = '';
      if (gitStat.isDirectory()) {
        configPath = path.join(gitPath, 'config');
      } else if (gitStat.isFile()) {
        const content = await fsp.readFile(gitPath, 'utf8');
        const match = content.match(/^gitdir:\s*(.+)$/mi);
        if (match) configPath = path.resolve(dir, match[1].trim(), 'config');
      }
      if (!configPath) return { hasGit: true, origin: '', origins: [] };
      const text = await fsp.readFile(configPath, 'utf8');
      let inRemote = false;
      const origins = [];
      for (const line of text.split(/\r?\n/)) {
        if (/^\s*\[/.test(line)) {
          inRemote = /^\s*\[remote\s+".+"\]\s*$/i.test(line);
          continue;
        }
        if (!inRemote) continue;
        const match = line.match(/^\s*url\s*=\s*(.+?)\s*$/i);
        if (match) origins.push(match[1]);
      }
      return { hasGit: true, origin: origins[0] || '', origins };
    } catch {
      return { hasGit: false, origin: '', origins: [] };
    }
  };

  const originMatchesRepo = (origin, owner, repoName) => {
    if (!origin || !owner || !repoName) return true;
    const escapedOwner = String(owner).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedRepo = String(repoName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[/:])${escapedOwner}/${escapedRepo}(?:\\.git)?(?:$|[/?#])`, 'i').test(String(origin));
  };

  const validateRepoDir = async (dir, ref, options = {}) => {
    try {
      const stat = await fsp.stat(dir);
      if (!stat.isDirectory()) return false;
    } catch {
      return false;
    }
    const git = await readGitOrigin(dir);
    if (options.requireGit && !git.hasGit) return false;
    const origins = Array.isArray(git.origins) && git.origins.length > 0 ? git.origins : [git.origin].filter(Boolean);
    if (origins.length > 0 && !origins.some((origin) => originMatchesRepo(origin, ref?.owner, ref?.repoName))) return false;
    return true;
  };

  const resolveRepoPath = async (ref, cwd) => {
    const owner = typeof ref === 'string' ? '' : String(ref?.owner || '');
    const repoName = typeof ref === 'string' ? String(ref) : String(ref?.repoName || '');
    if (!repoName) return '';
    const info = { owner, repoName };
    try {
      const workspaces = typeof ctx.workspaceRegistry?.list === 'function' ? ctx.workspaceRegistry.list() : [];
      const byName = (workspaces || []).find((w) => w?.path && path.basename(w.path).toLowerCase() === repoName.toLowerCase());
      if (byName?.path && await validateRepoDir(byName.path, info)) return byName.path;
    } catch {
      // ignore; fall through to configured templates
    }
    if (cwd) {
      const candidates = [cwd, path.join(cwd, repoName)];
      for (const candidate of candidates) {
        if (path.basename(candidate).toLowerCase() !== repoName.toLowerCase()) continue;
        if (await validateRepoDir(candidate, info)) return candidate;
      }
    }
    const baseDir = currentConfig.localRepoRoot ? path.resolve(currentConfig.localRepoRoot) : '';
    if (!baseDir) return '';
    if (path.basename(baseDir).toLowerCase() === repoName.toLowerCase()
      && await validateRepoDir(baseDir, info, { requireGit: true })) return baseDir;
    for (const template of currentConfig.localPathTemplates) {
      const candidate = path.resolve(expandPathTemplate(template, { baseDir, owner, repoName }));
      const rel = path.relative(baseDir, candidate);
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
      if (await validateRepoDir(candidate, info, { requireGit: true })) return candidate;
    }
    return '';
  };

  const ensurePrLocalPath = async (pr) => {
    if (!pr) return '';
    const beforeRepo = pr.repoPath || '';
    const beforeCwd = pr.cwd || '';
    let repoPath = beforeRepo;
    if (repoPath) {
      try {
        const stat = await fsp.stat(repoPath);
        if (!stat.isDirectory()) repoPath = '';
      } catch {
        repoPath = '';
      }
    }
    if (!repoPath) repoPath = await resolveRepoPath(pr, pr.cwd || '');
    if (repoPath) pr.repoPath = repoPath;
    let cwdOk = false;
    if (pr.cwd) {
      try {
        const stat = await fsp.stat(pr.cwd);
        cwdOk = stat.isDirectory();
      } catch {
        // ignore
      }
    }
    if (repoPath && (!pr.cwd || !cwdOk)) {
      pr.cwd = repoPath;
    } else if (!pr.cwd && currentConfig.localRepoRoot) {
      try {
        const stat = await fsp.stat(currentConfig.localRepoRoot);
        if (stat.isDirectory()) pr.cwd = currentConfig.localRepoRoot;
      } catch {
        // ignore
      }
    }
    if (pr.repoPath !== beforeRepo || pr.cwd !== beforeCwd) await persist();
    return repoPath;
  };

  const ensureNotify = (pr) => {
    if (!pr.notify || typeof pr.notify !== 'object') pr.notify = normalizeNotify(null);
    if (!pr.notify.pipeline || typeof pr.notify.pipeline !== 'object') pr.notify.pipeline = normalizeNotify(null).pipeline;
    if (!pr.notify.review || typeof pr.notify.review !== 'object') pr.notify.review = normalizeNotify(null).review;
    return pr.notify;
  };

  const ensureFix = (pr) => {
    if (!pr.fix || typeof pr.fix !== 'object') pr.fix = normalizeFix(null);
    return pr.fix;
  };

  const withinRetryWindow = (lastAttemptAt) => {
    const timestamp = Date.parse(String(lastAttemptAt || ''));
    return Number.isFinite(timestamp) && Date.now() - timestamp < 5 * 60 * 1000;
  };

  const resolveLarkBinary = async () => {
    if (larkBinary) return larkBinary;
    if (feishu.larkCliPath) {
      larkBinary = { command: feishu.larkCliPath, argsPrefix: [] };
      return larkBinary;
    }
    const envPath = process.env.LARK_CLI_BIN || process.env.LARK_CLI_PATH || '';
    if (envPath) {
      larkBinary = { command: envPath, argsPrefix: [] };
      return larkBinary;
    }
    if (process.platform !== 'win32') {
      larkBinary = { command: 'lark-cli', argsPrefix: [] };
      return larkBinary;
    }
    for (const target of ['lark-cli.exe', 'lark-cli.cmd', 'lark-cli']) {
      const found = await runProcess('where.exe', [target], { timeoutMs: 5000 });
      if (found.status !== 0) continue;
      const lines = String(found.stdout || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
      for (const line of lines) {
        if (/\.exe$/i.test(line)) {
          larkBinary = { command: line, argsPrefix: [] };
          return larkBinary;
        }
        if (/\.(?:cmd|bat)$/i.test(line)) {
          const binExe = path.join(path.dirname(line), 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe');
          try {
            await fsp.access(binExe);
            larkBinary = { command: binExe, argsPrefix: [] };
            return larkBinary;
          } catch {
            // try the node entry of the npm shim
          }
          const runJs = path.join(path.dirname(line), 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
          try {
            await fsp.access(runJs);
            larkBinary = { command: process.execPath, argsPrefix: [runJs] };
            return larkBinary;
          } catch {
            // try the bare path below
          }
        }
        try {
          await fsp.access(line);
          larkBinary = { command: line, argsPrefix: [] };
          return larkBinary;
        } catch {
          // continue searching
        }
      }
    }
    return null;
  };

  const runLarkCli = async (args) => {
    const binary = await resolveLarkBinary();
    if (!binary) {
      return { status: -1, stdout: '', stderr: '', spawnError: '未找到 lark-cli，请先安装并加入 PATH，或配置 feishu.larkCliPath' };
    }
    return runProcess(binary.command, [...binary.argsPrefix, ...args], { timeoutMs: feishu.timeoutMs });
  };

  const resolveFeishuUserId = async () => {
    if (feishu.userId) return feishu.userId;
    if (larkUserIdCache) return larkUserIdCache;
    const result = await runLarkCli(['auth', 'status', '--json']);
    if (result.status !== 0) throw new Error(`获取当前飞书用户失败：${larkCliError(result)}`);
    const parsed = parseJsonLoose(result.stdout);
    const user = parsed?.identities?.user;
    // Bot notifications only need the user's open_id. In lark-cli 1.0.101
    // DPoP setup can fail (e.g. lock unavailable) while user identity is
    // reported unavailable, but bot identity still works and openId is kept.
    if (user && user.available === false && feishu.identity === 'user') {
      throw new Error(user.message || '当前飞书用户身份不可用，请先执行 lark-cli auth login');
    }
    const id = extractFeishuUserId(parsed);
    if (!id) throw new Error('未找到当前飞书用户 open_id，请先执行 lark-cli auth login');
    larkUserIdCache = id;
    return id;
  };

  const sendFeishuCard = async (pr, kind, card, fingerprint) => {
    const notify = ensureNotify(pr)[kind];
    const jobKey = `${pr.key}:${kind}`;
    if (notifyJobs.has(jobKey)) return notifyJobs.get(jobKey);
    const job = (async () => {
      notify.lastAttemptAt = new Date().toISOString();
      try {
        const userId = await resolveFeishuUserId();
        const args = buildLarkSendArgs({
          userId,
          identity: feishu.identity,
          card,
          idempotencyKey: `dshpr-${kind === 'pipeline' ? 'p' : 'r'}-${fingerprint}`,
        });
        const result = await runLarkCli(args);
        const parsed = parseLarkSendResult(result.stdout);
        if (result.status !== 0 || !parsed.ok) {
          const detail = parsed.error || larkCliError(result) || `lark-cli 退出码 ${result.status}`;
          throw new Error(detail);
        }
        notify.fingerprint = fingerprint;
        notify.sentAt = new Date().toISOString();
        notify.messageId = parsed.messageId || '';
        notify.chatId = parsed.chatId || '';
        notify.error = '';
        state.updatedAt = new Date().toISOString();
        await persist();
      } catch (error) {
        notify.error = messageOf(error);
        state.updatedAt = new Date().toISOString();
        await persist();
        console.warn(`[dsh-pr-tracker] feishu ${kind} notify failed:`, messageOf(error));
      }
    })().finally(() => {
      notifyJobs.delete(jobKey);
    });
    notifyJobs.set(jobKey, job);
    return job;
  };

  const maybeNotifyPipeline = async (pr) => {
    if (!pr || !feishu.enabled || !feishu.notifyPipeline) return;
    const notify = ensureNotify(pr);
    if (pr.state !== 'open') return;
    const status = pr.pipeline?.status || pr.pipelineHint || 'none';
    if (status !== 'failed') {
      if (notify.pipeline.fingerprint || notify.pipeline.error) {
        notify.pipeline.fingerprint = '';
        notify.pipeline.error = '';
        state.updatedAt = new Date().toISOString();
        await persist();
      }
      return;
    }
    const fingerprint = pipelineNotificationFingerprint(pr);
    if (notify.pipeline.fingerprint === fingerprint) return;
    if (notify.pipeline.error && withinRetryWindow(notify.pipeline.lastAttemptAt)) return;
    const card = buildPipelineFeishuCard(pr, { maxItems: feishu.maxItems });
    await sendFeishuCard(pr, 'pipeline', card, fingerprint);
  };

  const maybeNotifyReview = async (pr) => {
    if (!pr || !feishu.enabled || !feishu.notifyReview) return;
    const notify = ensureNotify(pr);
    if (pr.state !== 'open') return;
    const analysis = ensureAnalysis(pr);
    const commentsFingerprint = aiCommentsFingerprint(pr.comments || []);
    const analysisReady = !currentConfig.autoAnalysis || (analysis.status === 'done' && analysis.fingerprint === commentsFingerprint);
    if (!analysisReady) return;
    const needs = needsFixComments(pr);
    const fingerprint = reviewNotificationFingerprint(pr);
    if (needs.length === 0) {
      // 没有需修复意见时不发送；记录当前指纹作为“已处理”，避免后续人工切换决策触发补发。
      if (notify.review.fingerprint !== fingerprint || notify.review.error) {
        notify.review.fingerprint = fingerprint;
        notify.review.error = '';
        state.updatedAt = new Date().toISOString();
        await persist();
      }
      return;
    }
    if (notify.review.fingerprint === fingerprint) return;
    if (notify.review.error && withinRetryWindow(notify.review.lastAttemptAt)) return;
    const card = buildReviewFeishuCard(pr, { maxItems: feishu.maxItems });
    await sendFeishuCard(pr, 'review', card, fingerprint);
  };

  const refreshPr = async (pr) => {
    await ensurePrLocalPath(pr);
    const now = new Date().toISOString();
    const cwd = pr.repoPath || pr.cwd || undefined;
    const view = await runGitcode(['pr', 'view', String(pr.number), '-R', pr.repo, '--json'], cwd);
    pr.lastRefreshedAt = now;
    if (view.auth) {
      pr.error = 'gitcode CLI 未登录，请执行 gitcode auth login（或配置 GC_TOKEN）';
      state.authError = pr.error;
      return false;
    }
    if (view.status !== 0) {
      pr.error = cleanError(view) || 'gitcode pr view 执行失败';
      return false;
    }
    const parsed = parseJsonLoose(view.stdout);
    if (!parsed) {
      pr.error = '无法解析 gitcode pr view 的 JSON 输出';
      return false;
    }
    const normalized = normalizePr(extractPrObject(parsed), pr.repo, pr.number);
    Object.assign(pr, normalized, { error: '' });
    if (pr.fix && pr.fix.baseCommit) {
      pr.fix.stale = Boolean(pr.headSha && pr.fix.baseCommit !== pr.headSha);
    }
    state.authError = '';

    const runsResult = await runGitcode(['actions', 'run', 'list', '-R', pr.repo, '--pr', String(pr.number), '--json'], cwd);
    if (runsResult.auth) {
      pr.pipeline = { ...(pr.pipeline || { runs: [], status: pr.pipelineHint || 'none' }), updatedAt: now, error: 'gitcode CLI 未登录，请执行 gitcode auth login（或配置 GC_TOKEN）' };
      state.authError = pr.pipeline.error;
      return true;
    }
    if (runsResult.status !== 0) {
      pr.pipeline = { ...(pr.pipeline || { runs: [], status: pr.pipelineHint || 'none' }), updatedAt: now, error: cleanError(runsResult) || '获取流水线失败' };
      return true;
    }
    const runsParsed = parseJsonLoose(runsResult.stdout);
    const runsArray = findArrayWith(runsParsed, (item) => ['id', 'runId', 'run_id', 'pipelineId', 'pipeline_id', 'workflowRunId', 'workflow_run_id', 'status', 'name']
      .some((key) => key in item)) ?? [];
    const runs = runsArray.map((item) => normalizeRun(item, pr.repo));
    pr.pipeline = { runs, status: summarizePipelineForHead(runs, pr.headSha, pr.pipelineHint || ''), updatedAt: now, error: '' };
    void maybeNotifyPipeline(pr).catch((error) => {
      console.warn('[dsh-pr-tracker] pipeline notification failed:', messageOf(error));
    });
    return true;
  };

  const pullComments = async (pr) => {
    await ensurePrLocalPath(pr);
    const now = new Date().toISOString();
    const cwd = pr.repoPath || pr.cwd || undefined;
    const result = await runGitcode(
      ['pr', 'comments', String(pr.number), '-R', pr.repo, '--json', '--limit', '500'],
      cwd,
    );
    pr.commentsPulledAt = now;
    if (result.auth) {
      pr.commentsError = 'gitcode CLI 未登录，请执行 gitcode auth login（或配置 GC_TOKEN）';
      state.authError = pr.commentsError;
      return false;
    }
    if (result.status !== 0) {
      pr.commentsError = cleanError(result) || '获取检视意见失败';
      return false;
    }
    const parsed = parseJsonLoose(result.stdout);
    if (!parsed) {
      pr.commentsError = '无法解析 gitcode pr comments 的 JSON 输出';
      return false;
    }
    const array = findArrayWith(parsed, (item) => ['body', 'content', 'note', 'text', 'message', 'comment'].some((key) => key in item)) ?? [];
    const incoming = array.map((raw, index) => normalizeComment(raw, pr.repo, pr.number, index));
    const existing = new Map((pr.comments || []).map((comment) => [comment.id, comment]));
    pr.comments = incoming.map((comment) => {
      const old = existing.get(comment.id);
      if (!old) return { ...comment, isNew: comment.isReview };
      return {
        ...comment,
        manualDecision: Boolean(old.manualDecision),
        decision: comment.resolved
          ? 'ignored'
          : (old.manualDecision === true
            ? (old.decision === 'needs-fix' ? 'needs-fix' : 'ignored')
            : (old.decision === 'needs-fix' && comment.decision === 'needs-fix' ? 'needs-fix' : 'ignored')),
        isNew: old.body === comment.body ? Boolean(old.isNew) : comment.isReview,
      };
    });
    const needsFileLinks = incoming.some((comment) => comment.isAi && comment.isReview && (comment.line !== '' || comment.path));
    const changedFiles = needsFileLinks ? await fetchPrFiles(pr, cwd) : [];
    attachFileLinks(pr.comments, changedFiles, { repo: pr.repo, headSha: pr.headSha, number: pr.number });
    pr.commentsError = '';
    const analysis = pr.analysis;
    if (analysis && analysis.status === 'done' && analysis.fingerprint === analysisFingerprint(pr.comments)) {
      syncAnalysisDecisions(pr.comments, analysis.items);
    }
    maybeStartAnalysis(pr);
    void maybeNotifyReview(pr).catch((error) => {
      console.warn('[dsh-pr-tracker] review notification failed:', messageOf(error));
    });
    return true;
  };

  const ensureAnalysis = (pr) => {
    if (!pr.analysis || typeof pr.analysis !== 'object') {
      pr.analysis = {
        status: 'idle',
        fingerprint: '',
        summary: '',
        items: [],
        sessionId: '',
        startedAt: '',
        finishedAt: '',
        error: '',
        worktreeDir: '',
        sourceCommit: '',
        usedLatest: false,
      };
    }
    if (typeof pr.analysis.worktreeDir !== 'string') pr.analysis.worktreeDir = '';
    if (typeof pr.analysis.sourceCommit !== 'string') pr.analysis.sourceCommit = '';
    if (typeof pr.analysis.usedLatest !== 'boolean') pr.analysis.usedLatest = false;
    return pr.analysis;
  };

  const maybeStartAnalysis = (pr, options = {}) => {
    if (!currentConfig.autoAnalysis && !options.force) return;
    if (!pr) return;
    if (pr.state !== 'open' && !options.force) return;
    const analysis = ensureAnalysis(pr);
    const fingerprint = analysisFingerprint(pr.comments);
    const hasUnresolved = (pr.comments || []).some((comment) => comment && isReviewComment(comment) && !comment.resolved);
    if (!options.force) {
      if (analysis.status === 'running') return;
      if (analysis.fingerprint === fingerprint && (analysis.status === 'done' || analysis.status === 'error')) return;
      if (!hasUnresolved) {
        analysis.status = 'done';
        analysis.fingerprint = fingerprint;
        analysis.summary = '';
        analysis.items = [];
        analysis.startedAt = '';
        analysis.finishedAt = new Date().toISOString();
        analysis.error = '';
        void persist();
        return;
      }
    } else if (analysisJobs.has(pr.key)) {
      return;
    }
    if (analysisJobs.has(pr.key)) return;
    const cwd = pr.repoPath || pr.cwd || '';
    if (!cwd) {
      analysis.status = 'error';
      analysis.fingerprint = fingerprint;
      analysis.error = '该 PR 未找到本地代码目录，请检查列表页“配置”中的本地仓库根目录和目录模板';
      analysis.finishedAt = new Date().toISOString();
      void persist();
      return;
    }
    analysis.status = 'running';
    analysis.fingerprint = fingerprint;
    analysis.summary = '';
    analysis.items = [];
    analysis.startedAt = new Date().toISOString();
    analysis.finishedAt = '';
    analysis.error = '';
    state.updatedAt = new Date().toISOString();
    void persist();
    const job = analysisChain
      .then(() => runAnalysis(pr, fingerprint))
      .catch((error) => {
        console.warn('[dsh-pr-tracker] analysis failed:', messageOf(error));
      })
      .finally(() => {
        analysisJobs.delete(pr.key);
        if (currentConfig.autoAnalysis && pr.state === 'open' && analysisFingerprint(pr.comments) !== analysis.fingerprint) {
          setTimeout(() => { maybeStartAnalysis(pr); }, 500);
        }
      });
    analysisJobs.set(pr.key, job);
    analysisChain = job.catch(() => {});
  };

  const archiveAnalysisSession = async (sessionId) => {
    if (!sessionId) return;
    try {
      if (typeof ctx.workspaceRegistry?.archiveSession === 'function') {
        await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
      }
    } catch (error) {
      console.warn('[dsh-pr-tracker] archive analysis session failed:', messageOf(error));
    }
  };

  const runAnalysis = async (pr, fingerprint) => {
    const analysis = ensureAnalysis(pr);
    const comments = (pr.comments || []).filter((comment) => comment && isReviewComment(comment) && !comment.resolved);
    const previousSessionId = analysis.sessionId;
    analysis.status = 'running';
    analysis.fingerprint = fingerprint;
    analysis.summary = '';
    analysis.items = [];
    analysis.sessionId = '';
    analysis.startedAt = new Date().toISOString();
    analysis.finishedAt = '';
    analysis.error = '';
    state.updatedAt = new Date().toISOString();
    await persist();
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
      analysis.worktreeDir = worktree.dir;
      analysis.sourceCommit = worktree.commit;
      analysis.usedLatest = Boolean(worktree.usedLatest);
      state.updatedAt = new Date().toISOString();
      await persist();
      const created = await createAgentSession(pr, workspace);
      sessionId = created.sessionId;
      analysis.sessionId = sessionId;
      await persist();
      await applyAnalysisModel(sessionId);
      const prompt = buildAnalysisPrompt({
        pr,
        comments,
        repoPath: worktree.dir,
        cwd: workspace.path,
        workspaceDir: workspace.path,
        analysisWorktreeDir: worktree.dir,
        sourceCommit: worktree.commit,
      });
      await ctx.sessionController.prompt(
        {
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: prompt }],
        },
        AbortSignal.timeout(30000),
      );

      const deadline = Date.now() + currentConfig.analysisTimeoutSeconds * 1000;
      let raw = null;
      let lastText = '';
      let lastReason = '';
      while (Date.now() < deadline) {
        const remaining = Math.max(1000, deadline - Date.now());
        const waited = await ctx.sessionController.wait(
          { sessionId, timeoutMs: Math.min(remaining, 15000), maxMessages: 100 },
          AbortSignal.timeout(Math.min(remaining, 15000) + 5000),
        );
        lastReason = waited?.reason || '';
        const pending = Array.isArray(waited?.state?.pendingInput) ? waited.state.pendingInput : [];
        if (pending.length > 0 || lastReason === 'input-required') {
          throw new Error(`分析会话需要人工审批/输入（${pending.join('/') || 'input-required'}），已终止`);
        }
        raw = extractAnalysisFromRecords(waited?.output?.records);
        if (raw) break;
        const text = assistantTextFromRecords(waited?.output?.records);
        if (text) lastText = text;
        if (lastReason === 'idle') {
          if (text) throw new Error(`Agent 未返回有效 JSON：${text.slice(0, 300)}`);
          throw new Error('Agent 未返回有效分析结果');
        }
        await sleep(400);
      }
      if (!raw) {
        if (lastText) throw new Error(`Agent 未返回有效 JSON：${lastText.slice(0, 300)}`);
        throw new Error(lastReason === 'timeout' || !lastReason ? '分析超时，未收到有效结果' : 'Agent 未返回有效分析结果');
      }
      const normalized = normalizeAnalysis(raw, pr.comments);
      analysis.summary = normalized.summary;
      analysis.items = normalized.items;
      analysis.status = 'done';
      analysis.finishedAt = new Date().toISOString();
      analysis.error = '';
      syncAnalysisDecisions(pr.comments, normalized.items);
      state.updatedAt = new Date().toISOString();
      await persist();
    } catch (error) {
      analysis.status = 'error';
      analysis.error = messageOf(error);
      analysis.finishedAt = new Date().toISOString();
      state.updatedAt = new Date().toISOString();
      try {
        if (sessionId) await ctx.sessionController.cancel({ sessionId });
      } catch {
        // ignore cancel failure
      }
      await persist();
    } finally {
      void maybeNotifyReview(pr).catch((error) => {
        console.warn('[dsh-pr-tracker] review notification failed:', messageOf(error));
      });
    }
  };

  const discoverNewPrs = async () => {
    const repos = [...new Set(state.prs.map((pr) => pr.repo).filter(Boolean))];
    if (repos.length === 0) return;
    if (!gitCodeLogin) {
      const auth = await runGitcode(['auth', 'status']);
      gitCodeLogin = parseGitCodeLogin(`${auth.stdout}\n${auth.stderr}`);
      if (!gitCodeLogin) return;
    }
    const knownKeys = new Set(state.prs.map((pr) => pr.key));
    const discovered = [];
    for (const repo of repos) {
      const result = await runGitcode([
        'pr', 'list', '-R', repo, '--state', 'open',
        '--sort', 'created', '--direction', 'desc', '--limit', '30', '--json',
      ]);
      if (result.status !== 0) {
        console.warn(`[dsh-pr-tracker] discover PRs failed for ${repo}:`, cleanError(result));
        continue;
      }
      const creates = extractOwnedOpenPrs(result.stdout, repo, gitCodeLogin, knownKeys);
      for (const create of creates) {
        const now = new Date().toISOString();
        const repoPath = await resolveRepoPath(create, currentConfig.localRepoRoot);
        state.prs.push({
          ...create,
          createdAt: create.createdAt || now,
          recordedAt: now,
          cwd: repoPath || currentConfig.localRepoRoot,
          repoPath,
          lastRefreshedAt: '',
          error: '',
          pipeline: { runs: [], status: 'none', updatedAt: '', error: '' },
          pipelineHint: '',
          comments: [],
          commentsPulledAt: '',
          commentsError: '',
          notify: normalizeNotify(null),
          fix: normalizeFix(null),
          analysis: {
            status: 'idle', fingerprint: '', summary: '', items: [], sessionId: '',
            startedAt: '', finishedAt: '', error: '', worktreeDir: '', sourceCommit: '',
            usedLatest: false,
          },
        });
        knownKeys.add(create.key);
        discovered.push(create.key);
      }
    }
    if (discovered.length > 0) {
      state.updatedAt = new Date().toISOString();
      await persist();
      console.log(`[dsh-pr-tracker] discovered new PRs: ${discovered.join(', ')}`);
    }
  };

  const refreshAll = (force = false) => {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      await ensureLoaded();
      if (isConfigured()) await discoverNewPrs();
      for (const pr of [...state.prs]) {
        const finalized = pr.state === 'merged' || pr.state === 'closed';
        if (finalized && !force) continue;
        const ok = await refreshPr(pr);
        if (ok) await pullComments(pr);
        await persist();
      }
      state.updatedAt = new Date().toISOString();
      await persist();
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  };

  const pollOnce = async () => {
    try {
      await ensureLoaded();
      if (!isConfigured()) return;
      await refreshAll(false);
    } catch (error) {
      console.warn('[dsh-pr-tracker] poll failed:', messageOf(error));
    }
  };

  const snapshotState = () => ({
    prs: [...state.prs]
      .sort((a, b) => {
        const ta = Date.parse(a.createdAt || a.recordedAt || '') || 0;
        const tb = Date.parse(b.createdAt || b.recordedAt || '') || 0;
        if (tb !== ta) return tb - ta;
        return String(b.recordedAt || '').localeCompare(String(a.recordedAt || ''));
      })
      .map(summarizePr),
    authError: state.authError || '',
    updatedAt: state.updatedAt || '',
    pollIntervalSeconds: currentConfig.pollIntervalSeconds,
    configured: isConfigured(),
    config: publicConfig(),
  });

  const parseTemplateList = (value) => {
    const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/\r?\n/) : []);
    return list.map((item) => String(item ?? '').trim()).filter(Boolean);
  };

  const validateConfigInput = async (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('配置参数格式错误');
    const next = {};
    if ('localRepoRoot' in body) {
      const root = typeof body.localRepoRoot === 'string' ? body.localRepoRoot.trim() : '';
      if (root) {
        if (!path.isAbsolute(root)) throw new Error('本地仓库根目录必须是绝对路径');
        try {
          const stat = await fsp.stat(root);
          if (!stat.isDirectory()) throw new Error('not a directory');
        } catch {
          throw new Error(`本地仓库根目录不存在或不是目录：${root}`);
        }
      }
      next.localRepoRoot = root;
    }
    if ('localPathTemplates' in body) {
      const templates = parseTemplateList(body.localPathTemplates);
      if (templates.length === 0) throw new Error('至少需要一个目录模板');
      for (const template of templates) {
        const check = validatePathTemplate(template);
        if (!check.valid) throw new Error(`${check.error}：${template}`);
        const baseForCheck = next.localRepoRoot || currentConfig.localRepoRoot || path.resolve('__dsh_pr_base__');
        const candidate = path.resolve(expandPathTemplate(template, { baseDir: baseForCheck, owner: 'owner', repoName: 'repo' }));
        const rel = path.relative(path.resolve(baseForCheck), candidate);
        if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
          throw new Error(`目录模板必须指向本地仓库根目录下的子目录：${template}`);
        }
      }
      next.localPathTemplates = templates;
    }
    if ('pollIntervalSeconds' in body) {
      const value = Number(body.pollIntervalSeconds);
      if (!Number.isFinite(value) || value < 10 || value > 3600) throw new Error('轮询间隔必须在 10 到 3600 秒之间');
      next.pollIntervalSeconds = Math.round(value);
    }
    if ('autoAnalysis' in body) {
      next.autoAnalysis = body.autoAnalysis !== false && body.autoAnalysis !== 'false' && body.autoAnalysis !== 0 && body.autoAnalysis !== '0';
    }
    if ('analysisTimeoutSeconds' in body) {
      const value = Number(body.analysisTimeoutSeconds);
      if (!Number.isFinite(value) || value < 30 || value > 3600) throw new Error('分析超时必须在 30 到 3600 秒之间');
      next.analysisTimeoutSeconds = Math.round(value);
    }
    if ('analysisModel' in body) {
      const rawModel = body.analysisModel;
      const emptyModel = rawModel === null || rawModel === undefined
        || (typeof rawModel === 'string' && rawModel.trim() === '');
      const model = normalizeAnalysisModel(rawModel);
      if (!emptyModel && !model) throw new Error('分析模型配置无效，应为 provider/model');
      if (model) {
        if (ctx.llm && typeof ctx.llm.resolveCallConfig === 'function') {
          try {
            await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model });
          } catch (error) {
            throw new Error(`分析模型不可用：${messageOf(error)}`);
          }
        }
      }
      next.analysisModel = model;
    }
    if ('installDependencies' in body) {
      const value = String(body.installDependencies || '').trim();
      if (!['on-demand', 'before-fix', 'never'].includes(value)) {
        throw new Error('依赖安装策略必须是 on-demand、before-fix 或 never');
      }
      next.installDependencies = value;
    }
    return next;
  };

  const handleApi = async (req, res) => {
    const send = (status, payload) => {
      try {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(payload));
      } catch {
        // response already closed
      }
    };
    try {
      await ensureLoaded();
      const url = new URL(req.url || '/', 'http://localhost');
      const route = url.pathname.startsWith(API_PATH) ? url.pathname.slice(API_PATH.length) || '/' : '';

      if (req.method === 'GET' && route === '/state') {
        send(200, { ok: true, state: snapshotState() });
        return;
      }

      if (req.method === 'GET' && route === '/pr') {
        const key = url.searchParams.get('key') || '';
        const pr = state.prs.find((item) => item.key === key);
        if (!pr) {
          send(404, { ok: false, error: '未找到该 PR' });
          return;
        }
        let changed = false;
        for (const comment of pr.comments || []) {
          if (comment.isNew) {
            comment.isNew = false;
            changed = true;
          }
        }
        if (changed) await persist();
        send(200, { ok: true, pr: detailPr(pr) });
        return;
      }

      if (req.method === 'GET' && route === '/config') {
        send(200, { ok: true, config: publicConfig() });
        return;
      }

      if (req.method === 'POST') {
        const body = await readBody(req);
        const key = typeof body?.key === 'string' ? body.key : '';

        if (route === '/config') {
          const next = await validateConfigInput(body);
          const merged = normalizeRuntimeConfig({ ...publicConfig(), ...next }, currentConfig);
          await fsp.mkdir(DATA_DIR, { recursive: true });
          await fsp.writeFile(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
          applyRuntimeConfig(merged);
          for (const pr of state.prs) await ensurePrLocalPath(pr);
          state.updatedAt = new Date().toISOString();
          await persist();
          if (isConfigured()) void pollOnce();
          send(200, { ok: true, config: publicConfig(), state: snapshotState() });
          return;
        }

        if (!isConfigured()) {
          send(409, { ok: false, error: '请先点击列表页“配置”，设置本地仓库根目录后再使用插件' });
          return;
        }

        if (route === '/add') {
          const ref = parsePrRef(body?.input);
          if (!ref) {
            send(400, { ok: false, error: '请输入 GitCode PR 链接，例如 https://gitcode.com/owner/repo/pull/123，或 owner/repo#123' });
            return;
          }
          const existing = state.prs.find((item) => item.key === ref.key);
          if (existing) {
            send(200, { ok: true, existing: true, pr: detailPr(existing), state: snapshotState() });
            return;
          }
          const now = new Date().toISOString();
          const repoPath = await resolveRepoPath(ref, '');
          const pr = {
            ...ref,
            title: `PR #${ref.number}`,
            state: 'unknown',
            author: '',
            cwd: repoPath,
            repoPath,
            createdAt: now,
            recordedAt: now,
            lastRefreshedAt: '',
            error: '',
            pipeline: { runs: [], status: 'none', updatedAt: '', error: '' },
            pipelineHint: '',
            comments: [],
            commentsPulledAt: '',
            commentsError: '',
            notify: normalizeNotify(null),
            fix: normalizeFix(null),
            analysis: {
              status: 'idle',
              fingerprint: '',
              summary: '',
              items: [],
              sessionId: '',
              startedAt: '',
              finishedAt: '',
              error: '',
              worktreeDir: '',
              sourceCommit: '',
              usedLatest: false,
            },
          };
          state.prs.push(pr);
          const ok = await refreshPr(pr);
          if (!ok) {
            const index = state.prs.indexOf(pr);
            if (index >= 0) state.prs.splice(index, 1);
            state.updatedAt = new Date().toISOString();
            await persist();
            send(502, { ok: false, error: pr.error || '无法获取 PR 信息，请检查链接和 gitcode 登录状态', state: snapshotState() });
            return;
          }
          await pullComments(pr);
          state.updatedAt = new Date().toISOString();
          await persist();
          send(200, {
            ok: true,
            pr: detailPr(pr),
            state: snapshotState(),
            warning: pr.commentsError || pr.pipeline?.error || '',
          });
          return;
        }

        if (route === '/refresh') {
          if (key) {
            const pr = state.prs.find((item) => item.key === key);
            if (!pr) {
              send(404, { ok: false, error: '未找到该 PR' });
              return;
            }
            const ok = await refreshPr(pr);
            if (ok) await pullComments(pr);
            state.updatedAt = new Date().toISOString();
            await persist();
            send(200, { ok: true, pr: detailPr(pr), state: snapshotState(), warning: pr.error || pr.commentsError || pr.pipeline?.error || '' });
          } else {
            await refreshAll(true);
            send(200, { ok: true, state: snapshotState() });
          }
          return;
        }

        if (route === '/pull') {
          const pr = state.prs.find((item) => item.key === key);
          if (!pr) {
            send(404, { ok: false, error: '未找到该 PR' });
            return;
          }
          const ok = await pullComments(pr);
          state.updatedAt = new Date().toISOString();
          await persist();
          send(ok ? 200 : 502, { ok, error: ok ? undefined : pr.commentsError || '获取检视意见失败', pr: detailPr(pr), state: snapshotState() });
          return;
        }

        if (route === '/decision') {
          const pr = state.prs.find((item) => item.key === key);
          const comment = pr?.comments?.find((item) => item.id === String(body?.commentId));
          if (!pr || !comment) {
            send(404, { ok: false, error: '未找到该检视意见' });
            return;
          }
          comment.decision = body?.decision === 'needs-fix' && !comment.resolved ? 'needs-fix' : 'ignored';
          comment.manualDecision = true;
          // 人工标记需修复/忽略只更新本地状态，不触发飞书通知；同时同步已读指纹，避免下次轮询补发。
          ensureNotify(pr).review.fingerprint = reviewNotificationFingerprint(pr);
          state.updatedAt = new Date().toISOString();
          await persist();
          send(200, { ok: true, pr: detailPr(pr), state: snapshotState() });
          return;
        }

        if (route === '/analyze') {
          const pr = state.prs.find((item) => item.key === key);
          if (!pr) {
            send(404, { ok: false, error: '未找到该 PR' });
            return;
          }
          await ensurePrLocalPath(pr);
          maybeStartAnalysis(pr, { force: true });
          send(200, { ok: true, pr: detailPr(pr), state: snapshotState() });
          return;
        }

        if (route === '/delete') {
          const index = state.prs.findIndex((item) => item.key === key);
          if (index < 0) {
            send(404, { ok: false, error: '未找到该 PR' });
            return;
          }
          const [removed] = state.prs.splice(index, 1);
          const warnings = [];
          if (removed?.repoPath) {
            try {
              const fix = normalizeFix(removed.fix);
              if (fix.worktreeDir) {
                const result = await cleanupFixWorktree(removed.repoPath, fix);
                if (result.kept) warnings.push(`修复工作区有未提交修改，已保留：${fix.worktreeDir}`);
                if (result.warning) warnings.push(result.warning);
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
          state.updatedAt = new Date().toISOString();
          await persist();
          send(200, { ok: true, state: snapshotState(), warnings });
          return;
        }

        if (route === '/fix') {
          const pr = state.prs.find((item) => item.key === key);
          if (!pr) {
            send(404, { ok: false, error: '未找到该 PR' });
            return;
          }
          await ensurePrLocalPath(pr);
          const requestedIds = Array.isArray(body?.commentIds) ? body.commentIds.map(String) : [];
          const selected = (pr.comments || []).filter((comment) => comment.isAi && comment.decision === 'needs-fix' && (requestedIds.length === 0 || requestedIds.includes(comment.id)));
          if (selected.length === 0) {
            send(400, { ok: false, error: '没有标记为需修改的 AI 检视意见' });
            return;
          }
          const repoPath = pr.repoPath || pr.cwd || '';
          const cwd = repoPath;
          if (!cwd) {
            send(400, { ok: false, error: '该 PR 未找到本地代码目录，请检查列表页“配置”中的本地仓库根目录和目录模板' });
            return;
          }
          const analysis = ensureAnalysis(pr);
          if (analysis.status === 'running' || analysisJobs.has(pr.key)) {
            send(409, { ok: false, error: '该 PR 的分析正在进行，请等待分析完成后修复' });
            return;
          }
          let workspace;
          let fixInfo;
          try {
            workspace = await ensureWorkspaceForRepo(pr, repoPath);
            pr.workspaceDir = workspace.path;
            fixInfo = await prepareFixWorktree(pr, repoPath, workspace.path);
          } catch (error) {
            send(500, { ok: false, error: messageOf(error) });
            return;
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
            stale: Boolean(fixInfo.stale),
            dirty: Boolean(fixInfo.dirty),
            reusedWorktree: Boolean(fixInfo.reused),
            usedLatest: Boolean(fixInfo.usedLatest),
            installMode: currentConfig.installDependencies,
            installError: '',
            startedAt: new Date().toISOString(),
          });
          pr.fix = fix;
          state.updatedAt = new Date().toISOString();
          await persist();
          if (currentConfig.installDependencies === 'before-fix') {
            try {
              const install = await installWorktreeDependencies(fixInfo.dir);
              fix.installCommand = install.command || '';
              fix.installError = '';
            } catch (error) {
              fix.installError = messageOf(error);
              state.updatedAt = new Date().toISOString();
              await persist();
              send(500, { ok: false, error: fix.installError, pr: detailPr(pr), state: snapshotState() });
              return;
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
            installDependencies: currentConfig.installDependencies,
          });
          const result = await startFixSession(pr, prompt, workspace);
          if (result.sessionId) fix.sessionId = result.sessionId;
          pr.fix = fix;
          state.updatedAt = new Date().toISOString();
          await persist();
          if (!result.ok) {
            send(500, { ok: false, error: result.error, sessionId: result.sessionId || undefined, pr: detailPr(pr), state: snapshotState() });
            return;
          }
          send(200, {
            ok: true,
            sessionId: result.sessionId,
            reusedSession: Boolean(result.reusedSession),
            workspaceDir: workspace.path,
            fix: { ...fix },
            pr: detailPr(pr),
            state: snapshotState(),
          });
          return;
        }
      }

      send(404, { ok: false, error: 'Not found' });
    } catch (error) {
      send(500, { ok: false, error: messageOf(error) });
    }
  };

  const isPathWithin = (parent, child) => {
    const rel = path.relative(parent, child);
    return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };

  const ensureWorkspaceForRepo = async (pr, repoPath) => {
    const target = path.resolve(String(repoPath));
    const registry = ctx.workspaceRegistry;
    const matchesPath = (left, right) => {
      const a = path.resolve(left);
      const b = path.resolve(right);
      return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    };
    const pickDeepest = (workspaces) => {
      let best = null;
      let bestLength = -1;
      for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
        if (!workspace || workspace.id == null || !workspace.path) continue;
        const workspacePath = path.resolve(String(workspace.path));
        if (!isPathWithin(workspacePath, target)) continue;
        if (workspacePath.length > bestLength) {
          best = workspace;
          bestLength = workspacePath.length;
        }
      }
      return best;
    };
    let workspaces = [];
    try {
      if (registry && typeof registry.resolveByPath === 'function') {
        const resolved = await registry.resolveByPath(target);
        if (resolved?.id != null) {
          return { id: String(resolved.id), path: path.resolve(String(resolved.path || target)) };
        }
      }
      if (registry && typeof registry.list === 'function') workspaces = registry.list() || [];
      const best = pickDeepest(workspaces);
      if (best) return { id: String(best.id), path: path.resolve(String(best.path)) };
    } catch {
      // fall through to creating a workspace
    }
    const localRoot = currentConfig.localRepoRoot ? path.resolve(currentConfig.localRepoRoot) : '';
    let createPath = '';
    if (localRoot && isPathWithin(localRoot, target) && !matchesPath(localRoot, target)) {
      createPath = localRoot;
    } else if (pr?.cwd && path.isAbsolute(String(pr.cwd)) && isPathWithin(path.resolve(String(pr.cwd)), target)
      && !matchesPath(path.resolve(String(pr.cwd)), target)) {
      createPath = path.resolve(String(pr.cwd));
    } else {
      createPath = path.dirname(target);
    }
    try {
      if (registry && typeof registry.create === 'function') {
        const created = await registry.create(createPath);
        let wsPath = created?.path ? path.resolve(String(created.path)) : createPath;
        let wsId = created?.id != null ? String(created.id) : '';
        if (!wsId && typeof registry.list === 'function') {
          const found = pickDeepest(registry.list() || []);
          if (found) {
            wsId = String(found.id);
            wsPath = path.resolve(String(found.path));
          }
        }
        return { id: wsId, path: wsPath };
      }
    } catch (error) {
      console.warn('[dsh-pr-tracker] create workspace failed:', messageOf(error));
    }
    return { id: '', path: createPath };
  };

  const sessionExists = async (sessionId) => {
    if (!sessionId) return false;
    if (typeof ctx.sessionController?.list !== 'function') return true;
    try {
      const result = await ctx.sessionController.list({}, AbortSignal.timeout(5000));
      const items = result?.items ?? result?.sessions ?? (Array.isArray(result) ? result : []);
      return items.some((item) => item?.sessionId === sessionId || item?.id === sessionId);
    } catch {
      return true;
    }
  };

  const startFixSession = async (pr, promptText, workspace) => {
    const analysis = ensureAnalysis(pr);
    const fix = ensureFix(pr);
    let sessionId = '';
    let reusedSession = false;
    for (const candidate of [analysis.sessionId, fix.sessionId]) {
      if (candidate && await sessionExists(candidate)) {
        sessionId = candidate;
        reusedSession = true;
        break;
      }
    }
    if (!sessionId) {
      try {
        const created = await createAgentSession(pr, workspace);
        sessionId = created.sessionId;
      } catch (error) {
        return { ok: false, error: `创建本地会话失败：${messageOf(error)}` };
      }
    }
    fix.sessionId = sessionId;
    try {
      await ctx.sessionController.prompt(
        {
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: promptText }],
        },
        AbortSignal.timeout(30000),
      );
      return { ok: true, sessionId, reusedSession };
    } catch (error) {
      return { ok: false, sessionId, reusedSession, error: `会话已创建但发送修复指令失败：${messageOf(error)}` };
    }
  };

  const createAgentSession = async (pr, workspace) => {
    const rawPath = workspace?.path || pr.workspaceDir || pr.cwd || pr.repoPath || '';
    if (!rawPath) throw new Error('缺少会话工作目录');
    const wsPath = path.resolve(String(rawPath));
    const workspaceId = workspace?.id != null ? String(workspace.id) : '';
    const request = workspaceId ? { workspaceId } : { cwd: wsPath };
    let created;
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

  const applyAnalysisModel = async (sessionId) => {
    const model = currentConfig.analysisModel;
    if (!model) return;
    if (ctx.llm && typeof ctx.llm.resolveCallConfig === 'function') {
      await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model });
    }
    const agent = ctx.agents?.get?.(sessionId);
    if (!agent || !agent.model || typeof agent.model.select !== 'function') {
      throw new Error('无法获取分析会话的模型选择接口');
    }
    agent.model.select({ provider: model.provider, model: model.model });
  };

  const onToolResult = async (exec, result) => {
    try {
      if (!result || result.isError) return;
      const args = typeof exec?.arguments === 'string'
        ? parseJsonLoose(exec.arguments)
        : exec?.arguments;
      const command = typeof args === 'string'
        ? args
        : (typeof args?.command === 'string'
          ? args.command
          : (typeof args?.cmd === 'string'
            ? args.cmd
            : (typeof args?.script === 'string' ? args.script : '')));
      if (!command) return;
      const output = collectText(result);
      const creates = extractPrCreates(command, output);
      if (creates.length === 0) return;

      await ensureLoaded();
      if (!isConfigured()) return;
      const workdir = typeof args === 'object' && args !== null && typeof args.workdir === 'string'
        ? args.workdir
        : (typeof args === 'object' && args !== null && typeof args.cwd === 'string' ? args.cwd : '');
      const base = await sessionCwd(exec?.agent?.id);
      let cwd = '';
      if (workdir) cwd = path.isAbsolute(workdir) ? workdir : (base ? path.resolve(base, workdir) : '');
      if (!cwd) cwd = base;
      const now = new Date().toISOString();
      let changed = false;
      for (const create of creates) {
        let pr = state.prs.find((item) => item.key === create.key);
        if (!pr) {
          const repoPath = await resolveRepoPath(create, cwd);
          pr = {
            ...create,
            title: create.title || `PR #${create.number}`,
            state: 'open',
            author: '',
            cwd,
            repoPath,
            createdAt: now,
            recordedAt: now,
            lastRefreshedAt: '',
            error: '',
            pipeline: { runs: [], status: 'none', updatedAt: '', error: '' },
            pipelineHint: '',
            comments: [],
            commentsPulledAt: '',
            commentsError: '',
            notify: normalizeNotify(null),
            fix: normalizeFix(null),
            analysis: {
              status: 'idle',
              fingerprint: '',
              summary: '',
              items: [],
              sessionId: '',
              startedAt: '',
              finishedAt: '',
              error: '',
              worktreeDir: '',
              sourceCommit: '',
              usedLatest: false,
            },
          };
          state.prs.push(pr);
          changed = true;
        } else {
          if (!pr.cwd && cwd) { pr.cwd = cwd; changed = true; }
          if (!pr.repoPath) {
            const repoPath = await resolveRepoPath(create, pr.cwd || cwd);
            if (repoPath) { pr.repoPath = repoPath; changed = true; }
          }
          if (create.title && !pr.title) { pr.title = create.title; changed = true; }
        }
      }
      if (changed) {
        state.updatedAt = now;
        await persist();
        setTimeout(() => { void refreshAll(true).catch(() => {}); }, 1200);
      }
    } catch (error) {
      console.warn('[dsh-pr-tracker] handle tool result failed:', messageOf(error));
    }
  };

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: API_PATH, handler: handleApi }), 'dsh-pr-tracker: web api');
  ctx.effect(() => ctx.on('tools/result', (exec, result) => { void onToolResult(exec, result); }), 'dsh-pr-tracker: tool create detection');

  ctx.effect(() => {
    restartPollTimer = () => {
      if (pollTimerDispose) {
        try { pollTimerDispose(); } catch { /* ignore */ }
        pollTimerDispose = null;
      }
      pollTimerDispose = ctx.timer.interval(() => { void pollOnce(); }, currentConfig.pollIntervalSeconds * 1000);
    };
    restartPollTimer();
    return () => {
      restartPollTimer = null;
      if (pollTimerDispose) {
        try { pollTimerDispose(); } catch { /* ignore */ }
        pollTimerDispose = null;
      }
    };
  }, 'dsh-pr-tracker: poll interval');
  ctx.effect(() => {
    const dispose = ctx.timer.timeout(() => { void pollOnce(); }, 2500);
    return () => { try { dispose?.(); } catch { /* ignore */ } };
  }, 'dsh-pr-tracker: initial poll');
  ctx.effect(() => () => {
    void persistChain.finally(() => {
      try { store?.close(); } catch { /* ignore */ }
      store = null;
    });
  }, 'dsh-pr-tracker: sqlite store');
}

function normalizeStoredPr(pr) {
  const analysisRaw = pr?.analysis && typeof pr.analysis === 'object' ? pr.analysis : {};
  const analysis = {
    status: ['idle', 'running', 'done', 'error'].includes(analysisRaw.status) ? analysisRaw.status : 'idle',
    fingerprint: typeof analysisRaw.fingerprint === 'string' ? analysisRaw.fingerprint : '',
    summary: typeof analysisRaw.summary === 'string' ? analysisRaw.summary : '',
    items: Array.isArray(analysisRaw.items)
      ? analysisRaw.items.map((item) => ({
          commentId: String(item?.commentId ?? item?.comment_id ?? item?.id ?? ''),
          verdict: ['needs-fix', 'no-fix', 'uncertain'].includes(item?.verdict) ? item.verdict : 'uncertain',
          reason: String(item?.reason ?? ''),
          suggestion: String(item?.suggestion ?? ''),
        })).filter((item) => item.commentId)
      : [],
    sessionId: typeof analysisRaw.sessionId === 'string' ? analysisRaw.sessionId : '',
    startedAt: typeof analysisRaw.startedAt === 'string' ? analysisRaw.startedAt : '',
    finishedAt: typeof analysisRaw.finishedAt === 'string' ? analysisRaw.finishedAt : '',
    error: typeof analysisRaw.error === 'string' ? analysisRaw.error : '',
    worktreeDir: typeof analysisRaw.worktreeDir === 'string' ? analysisRaw.worktreeDir : '',
    sourceCommit: typeof analysisRaw.sourceCommit === 'string' ? analysisRaw.sourceCommit : '',
    usedLatest: analysisRaw.usedLatest === true,
  };
  if (analysis.status === 'running') {
    analysis.status = 'idle';
    analysis.startedAt = '';
    analysis.error = '';
  }
  const pipeline = pr?.pipeline && typeof pr.pipeline === 'object'
    ? {
        runs: Array.isArray(pr.pipeline.runs)
          ? pr.pipeline.runs.map((run) => {
              const item = { ...run };
              item.headSha = String(item.headSha || item.head_sha || item.sha || '');
              if (!item.url && item.id && /^[^/\s]+\/[^/\s]+$/.test(String(pr?.repo ?? ''))) {
                item.url = `https://gitcode.com/${pr.repo}/actions/runs/${item.id}`;
              }
              return item;
            })
          : [],
        status: pr.pipeline.status || 'none',
        updatedAt: pr.pipeline.updatedAt || '',
        error: pr.pipeline.error || '',
      }
    : { runs: [], status: pr?.pipelineHint || 'none', updatedAt: '', error: '' };
  const comments = Array.isArray(pr?.comments)
    ? pr.comments.map((comment, index) => {
        const normalized = normalizeComment(comment, pr?.repo, pr?.number ?? '', index);
        const analyzed = analysis.items.find((item) => item.commentId === String(comment?.id));
        let decision = 'ignored';
        if (!normalized.isReview) {
          decision = 'ignored';
        } else if (!normalized.resolved) {
          if (comment?.manualDecision === true) {
            decision = comment.decision === 'needs-fix' ? 'needs-fix' : 'ignored';
          } else if (analysis.status === 'done' && analyzed) {
            decision = analyzed.verdict === 'needs-fix' ? 'needs-fix' : 'ignored';
          } else {
            decision = normalized.decision === 'needs-fix' && comment?.decision === 'needs-fix' ? 'needs-fix' : 'ignored';
          }
        }
        return {
          ...normalized,
          decision,
          manualDecision: Boolean(comment?.manualDecision),
          isNew: Boolean(comment?.isNew),
        };
      })
    : [];
  const { commentsFile: _legacyCommentsFile, ...restPr } = pr || {};
  return {
    ...restPr,
    cwd: pr?.cwd || '',
    repoPath: pr?.repoPath || '',
    headRepo: String(pr?.headRepo || pr?.repo || ''),
    headOwner: String(pr?.headOwner || String(pr?.headRepo || pr?.repo || '').split('/')[0] || ''),
    headRepoUrl: String(pr?.headRepoUrl || ''),
    workspaceDir: String(pr?.workspaceDir || ''),
    fix: normalizeFix(pr?.fix),
    pipeline,
    comments,
    analysis,
    notify: normalizeNotify(pr?.notify),
  };
}

async function cleanupLegacyJsonFiles() {
  const names = new Set(['state.json', 'state.json.pre-sqlite.bak']);
  try {
    const entries = await fsp.readdir(DATA_DIR);
    for (const name of entries) {
      if (!names.has(name) && !/^[A-Za-z0-9_.-]+__pr\d+\.json$/.test(name)) continue;
      await fsp.unlink(path.join(DATA_DIR, name)).catch(() => {});
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') console.warn('[dsh-pr-tracker] cleanup legacy json failed:', messageOf(error));
  }
}

function summarizePr(pr) {
  const comments = Array.isArray(pr.comments) ? pr.comments : [];
  const ai = comments.filter((comment) => comment.isAi && comment.isReview);
  const needs = ai.filter((comment) => comment.decision === 'needs-fix');
  const analysis = pr.analysis && typeof pr.analysis === 'object' ? pr.analysis : {};
  const fingerprint = analysisFingerprint(comments);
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
    newCount: ai.filter((comment) => comment.isNew && comment.decision === 'needs-fix').length,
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
    notify: summarizeNotify(pr.notify),
  };
}

function detailPr(pr) {
  const runs = (pr.pipeline?.runs || []).slice();
  const analysis = pr.analysis && typeof pr.analysis === 'object' ? pr.analysis : {};
  return {
    ...summarizePr(pr),
    pipelineHint: pr.pipelineHint || '',
    pipeline: {
      status: pr.pipeline?.status || pr.pipelineHint || 'none',
      updatedAt: pr.pipeline?.updatedAt || '',
      error: pr.pipeline?.error || '',
      runs,
    },
    runs,
    comments: (pr.comments || []).map((comment) => ({ ...comment })),
    analysis: {
      status: analysis.status || 'idle',
      fingerprint: analysis.fingerprint || '',
      summary: analysis.summary || '',
      items: Array.isArray(analysis.items) ? analysis.items.map((item) => ({ ...item })) : [],
      sessionId: analysis.sessionId || '',
      startedAt: analysis.startedAt || '',
      finishedAt: analysis.finishedAt || '',
      error: analysis.error || '',
      worktreeDir: analysis.worktreeDir || '',
      sourceCommit: analysis.sourceCommit || '',
      usedLatest: Boolean(analysis.usedLatest),
      stale: Boolean(analysis.fingerprint && analysis.fingerprint !== analysisFingerprint(pr.comments || [])),
    },
    fix: normalizeFix(pr.fix),
  };
}

async function fetchPrFiles(pr, cwd) {
  const repoParts = String(pr?.repo || '').split('/');
  if (repoParts.length !== 2) return [];
  const files = [];
  const seen = new Set();
  for (let page = 1; page <= 20; page += 1) {
    const result = await runGitcode(
      ['api', `repos/${repoParts[0]}/${repoParts[1]}/pulls/${pr.number}/files?per_page=100&page=${page}`],
      cwd,
    );
    if (result.auth || result.status !== 0) break;
    const parsed = parseJsonLoose(result.stdout);
    const array = Array.isArray(parsed)
      ? parsed
      : (findArrayWith(parsed, (item) => ['filename', 'new_path', 'patch', 'path'].some((key) => key in item)) ?? []);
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

function runGitcode(args, cwd) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn(COMMAND, args, { cwd: cwd || undefined, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    } catch (error) {
      finish({ status: -1, stdout: '', stderr: '', auth: false, spawnError: messageOf(error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 4_000_000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 1_000_000) stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ status: -2, stdout, stderr, auth: false, spawnError: 'gitcode 命令执行超时' });
    }, 30000);
    child.on('error', (error) => {
      clearTimeout(timer);
      finish({ status: -1, stdout, stderr, auth: false, spawnError: messageOf(error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const all = `${stdout}\n${stderr}`;
      const auth = /not authenticated|not logged[ -]?in|未登录|gc auth login|gitcode auth login/i.test(all);
      finish({ status: typeof code === 'number' ? code : -1, stdout, stderr, auth, spawnError: '' });
    });
  });
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd || undefined,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: Boolean(options.shell),
        env: options.env || process.env,
      });
    } catch (error) {
      finish({ status: -1, stdout: '', stderr: '', spawnError: messageOf(error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 2_000_000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 1_000_000) stderr += chunk.toString('utf8');
    });
    const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 30000);
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ status: -2, stdout, stderr, spawnError: `命令执行超时（${timeoutMs}ms）` });
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      finish({ status: -1, stdout, stderr, spawnError: messageOf(error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ status: typeof code === 'number' ? code : -1, stdout, stderr, spawnError: '' });
    });
  });
}

function sameFsPath(left, right) {
  const a = path.resolve(String(left || ''));
  const b = path.resolve(String(right || ''));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function repoUrlMatches(origin, owner, repoName) {
  if (!origin || !owner || !repoName) return false;
  const escapedOwner = String(owner).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedRepo = String(repoName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[/:])${escapedOwner}/${escapedRepo}(?:\\.git)?(?:$|[/?#])`, 'i').test(String(origin));
}

async function listGitWorktrees(repoPath) {
  const res = await runProcess(GIT, ['-C', repoPath, 'worktree', 'list', '--porcelain'], { cwd: repoPath, timeoutMs: 15000 });
  if (res.status !== 0) return [];
  const list = [];
  let current = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim()) {
      if (current) { list.push(current); current = null; }
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) list.push(current);
      current = { path: line.slice(9).trim(), head: '', branch: '', detached: false };
    } else if (current) {
      if (line.startsWith('HEAD ')) current.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) current.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (line.trim() === 'detached') current.detached = true;
    }
  }
  if (current) list.push(current);
  return list;
}

async function getWorktreeChanges(dir) {
  const res = await runProcess(GIT, ['-C', dir, 'status', '--porcelain', '--untracked-files=all'], { cwd: dir, timeoutMs: 30000 });
  if (res.status !== 0) return [`(git status 失败：${cleanError(res) || '未知错误'})`];
  return filterWorktreeStatus(res.stdout);
}

async function readGitRemotes(repoPath) {
  const res = await runProcess(GIT, ['-C', repoPath, 'remote'], { cwd: repoPath, timeoutMs: 15000 });
  if (res.status !== 0) return [];
  const remotes = [];
  for (const name of res.stdout.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const urlRes = await runProcess(GIT, ['-C', repoPath, 'remote', 'get-url', name], { cwd: repoPath, timeoutMs: 15000 });
    if (urlRes.status === 0) remotes.push({ name, url: urlRes.stdout.trim() });
  }
  return remotes;
}

async function findMatchingRemote(repoPath, pr) {
  const [owner = '', repoName = ''] = String(pr?.headRepo || pr?.repo || '').split('/');
  if (!owner || !repoName) return '';
  const remotes = await readGitRemotes(repoPath);
  return remotes.find((remote) => repoUrlMatches(remote.url, owner, repoName))?.name || '';
}

async function resolvePrCommit(repoPath, pr) {
  const inside = await runProcess(GIT, ['-C', repoPath, 'rev-parse', '--is-inside-work-tree'], { cwd: repoPath, timeoutMs: 15000 });
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
    throw new Error(`本地路径不是 Git 仓库：${repoPath}`);
  }
  const branch = String(pr?.branch || '').trim();
  const headSha = String(pr?.headSha || '').trim();
  const hasCommit = async (sha) => {
    if (!sha) return false;
    const res = await runProcess(GIT, ['-C', repoPath, 'cat-file', '-e', `${sha}^{commit}`], { cwd: repoPath, timeoutMs: 15000 });
    return res.status === 0;
  };
  let commit = '';
  if (await hasCommit(headSha)) commit = headSha;
  if (!commit) {
    if (!branch && !headSha) throw new Error('该 PR 缺少源分支信息，无法检出分析工作区');
    const remotes = await readGitRemotes(repoPath);
    const [headOwner = '', headRepoName = ''] = String(pr?.headRepo || pr?.repo || '').split('/');
    const matched = remotes.find((remote) => repoUrlMatches(remote.url, headOwner, headRepoName));
    const targets = [];
    if (matched) targets.push(matched.name);
    for (const remote of remotes) if (!targets.includes(remote.name)) targets.push(remote.name);
    const headUrl = String(pr?.headRepoUrl || '').trim();
    if (headUrl) targets.push(headUrl);
    const fetchFrom = async (target, ref, requireHeadSha) => {
      const fetched = await runProcess(GIT, ['-C', repoPath, 'fetch', '--no-tags', target, ref], { cwd: repoPath, timeoutMs: 120000 });
      if (fetched.status !== 0) return false;
      if (requireHeadSha && await hasCommit(headSha)) {
        commit = headSha;
        return true;
      }
      const shaResult = await runProcess(GIT, ['-C', repoPath, 'rev-parse', 'FETCH_HEAD^{commit}'], { cwd: repoPath, timeoutMs: 15000 });
      const sha = shaResult.status === 0 ? shaResult.stdout.trim() : '';
      if (sha) {
        commit = sha;
        return true;
      }
      return false;
    };
    if (branch) {
      for (const target of targets) {
        if (await fetchFrom(target, branch, true)) break;
      }
    }
    if (!commit && headSha) {
      for (const target of targets) {
        const fetched = await runProcess(GIT, ['-C', repoPath, 'fetch', '--no-tags', target, headSha], { cwd: repoPath, timeoutMs: 120000 });
        if (fetched.status === 0 && await hasCommit(headSha)) {
          commit = headSha;
          break;
        }
      }
    }
  }
  if (!commit) {
    throw new Error(`无法获取 PR 源分支（${branch || headSha || '未知'}）的提交，请确认本地仓库可拉取该分支`);
  }
  const usedLatest = !headSha ? Boolean(branch && commit) : commit !== headSha;
  return { commit, usedLatest };
}

async function prepareAnalysisWorktree(pr, repoPath, workspaceDir) {
  const repoName = String(pr?.repoName || String(pr?.repo || '').split('/')[1] || path.basename(String(repoPath || '')) || 'repo');
  const root = path.join(path.resolve(String(workspaceDir)), '.worktrees');
  const dir = path.join(root, worktreeDirName({ repoName, number: pr.number, kind: 'analysis' }));
  await fsp.mkdir(root, { recursive: true });
  const resolved = await resolvePrCommit(repoPath, pr);
  const worktrees = await listGitWorktrees(repoPath);
  const existing = worktrees.find((item) => sameFsPath(item.path, dir));
  if (existing) {
    const changes = await getWorktreeChanges(dir);
    if (changes.length > 0) throw new Error(`分析工作区存在未提交修改，无法覆盖：${dir}`);
    const removed = await runProcess(GIT, ['-C', repoPath, 'worktree', 'remove', '--force', dir], { cwd: repoPath, timeoutMs: 60000 });
    if (removed.status !== 0) throw new Error(`无法清理旧分析工作区：${cleanError(removed)}`);
  } else {
    let exists = false;
    try { await fsp.access(dir); exists = true; } catch { /* not exists */ }
    if (exists) throw new Error(`分析工作区路径已被占用：${dir}`);
  }
  const added = await runProcess(GIT, ['-C', repoPath, 'worktree', 'add', '--detach', dir, resolved.commit], { cwd: repoPath, timeoutMs: 180000 });
  if (added.status !== 0) throw new Error(`无法检出 PR 源分支（${pr?.branch || resolved.commit.slice(0, 12)}）：${cleanError(added)}`);
  return { dir, commit: resolved.commit, usedLatest: resolved.usedLatest };
}

async function prepareFixWorktree(pr, repoPath, workspaceDir) {
  const repoName = String(pr?.repoName || String(pr?.repo || '').split('/')[1] || path.basename(String(repoPath || '')) || 'repo');
  const root = path.join(path.resolve(String(workspaceDir)), '.worktrees');
  const dir = path.join(root, worktreeDirName({ repoName, number: pr.number, kind: 'fix' }));
  const branchName = fixBranchName({ repoName, number: pr.number });
  await fsp.mkdir(root, { recursive: true });
  const remotes = await findMatchingRemote(repoPath, pr);
  const existing = (await listGitWorktrees(repoPath)).find((item) => sameFsPath(item.path, dir));
  if (existing) {
    const headRes = await runProcess(GIT, ['-C', dir, 'rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15000 });
    const head = headRes.status === 0 ? headRes.stdout.trim() : '';
    const branchRes = await runProcess(GIT, ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, timeoutMs: 15000 });
    const actualBranch = branchRes.status === 0 ? branchRes.stdout.trim() : '';
    return {
      dir,
      branch: actualBranch && actualBranch !== 'HEAD' ? actualBranch : branchName,
      created: false,
      reused: true,
      stale: Boolean(pr.headSha && head && head !== String(pr.headSha)),
      dirty: (await getWorktreeChanges(dir)).length > 0,
      commit: head,
      usedLatest: Boolean(!pr.headSha),
      remote: remotes,
    };
  }
  let exists = false;
  try { await fsp.access(dir); exists = true; } catch { /* not exists */ }
  if (exists) throw new Error(`修复工作区路径已被占用但不是当前仓库的 worktree：${dir}`);
  const resolved = await resolvePrCommit(repoPath, pr);
  const branchOwner = (await listGitWorktrees(repoPath)).find((item) => item.branch === branchName);
  if (branchOwner) throw new Error(`本地修复分支 ${branchName} 已被其他工作区使用：${branchOwner.path}`);
  const branchCheck = await runProcess(GIT, ['-C', repoPath, 'show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { cwd: repoPath, timeoutMs: 15000 });
  const branchExists = branchCheck.status === 0;
  const added = branchExists
    ? await runProcess(GIT, ['-C', repoPath, 'worktree', 'add', dir, branchName], { cwd: repoPath, timeoutMs: 180000 })
    : await runProcess(GIT, ['-C', repoPath, 'worktree', 'add', '-b', branchName, dir, resolved.commit], { cwd: repoPath, timeoutMs: 180000 });
  if (added.status !== 0) throw new Error(`无法创建修复工作区（${pr.branch || resolved.commit.slice(0, 12)}）：${cleanError(added)}`);
  const headRes = await runProcess(GIT, ['-C', dir, 'rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15000 });
  const head = headRes.status === 0 ? headRes.stdout.trim() : '';
  if (remotes && pr.branch) {
    const fetchTrack = await runProcess(GIT, ['-C', repoPath, 'fetch', '--no-tags', remotes, `${pr.branch}:refs/remotes/${remotes}/${pr.branch}`], { cwd: repoPath, timeoutMs: 120000 });
    if (fetchTrack.status === 0) {
      await runProcess(GIT, ['-C', dir, 'branch', '--set-upstream-to', `${remotes}/${pr.branch}`], { cwd: dir, timeoutMs: 15000 });
    }
  }
  return {
    dir,
    branch: branchName,
    created: true,
    reused: false,
    stale: Boolean(pr.headSha && head && head !== String(pr.headSha)),
    dirty: (await getWorktreeChanges(dir)).length > 0,
    commit: head,
    usedLatest: resolved.usedLatest,
    remote: remotes,
  };
}

async function cleanupAnalysisWorktree(repoPath, dir) {
  if (!dir) return { removed: false };
  const existing = (await listGitWorktrees(repoPath)).find((item) => sameFsPath(item.path, dir));
  if (!existing) return { removed: false };
  const changes = await getWorktreeChanges(dir);
  if (changes.length > 0) throw new Error(`分析工作区存在未提交修改，已保留：${dir}`);
  const removed = await runProcess(GIT, ['-C', repoPath, 'worktree', 'remove', '--force', dir], { cwd: repoPath, timeoutMs: 60000 });
  if (removed.status !== 0) throw new Error(cleanError(removed) || `无法移除分析工作区：${dir}`);
  return { removed: true };
}

async function cleanupFixWorktree(repoPath, fix) {
  const dir = String(fix?.worktreeDir || '');
  const result = { removed: false, kept: false, branchRemoved: false, warning: '' };
  if (!dir) return result;
  const existing = (await listGitWorktrees(repoPath)).find((item) => sameFsPath(item.path, dir));
  if (!existing) {
    let exists = false;
    try { await fsp.access(dir); exists = true; } catch { /* not exists */ }
    if (exists) {
      result.kept = true;
      result.warning = `修复工作区目录存在但不是当前仓库的 worktree，已保留：${dir}`;
    }
    return result;
  }
  const changes = await getWorktreeChanges(dir);
  if (changes.length > 0) {
    result.kept = true;
    return result;
  }
  const branchName = existing.branch || String(fix.branch || '');
  const baseCommit = String(fix.baseCommit || '');
  const removed = await runProcess(GIT, ['-C', repoPath, 'worktree', 'remove', '--force', dir], { cwd: repoPath, timeoutMs: 60000 });
  if (removed.status !== 0) {
    result.kept = true;
    result.warning = cleanError(removed) || `无法移除修复工作区：${dir}`;
    return result;
  }
  result.removed = true;
  if (!branchName) return result;
  let canDeleteBranch = false;
  if (baseCommit) {
    const unique = await runProcess(GIT, ['-C', repoPath, 'rev-list', '--count', `${baseCommit}..${branchName}`], { cwd: repoPath, timeoutMs: 15000 });
    if (unique.status === 0 && Number(unique.stdout.trim()) === 0) canDeleteBranch = true;
  }
  if (canDeleteBranch) {
    const deleted = await runProcess(GIT, ['-C', repoPath, 'branch', '-D', branchName], { cwd: repoPath, timeoutMs: 15000 });
    if (deleted.status === 0) result.branchRemoved = true;
    else result.warning = cleanError(deleted) || `无法删除本地修复分支：${branchName}`;
  } else {
    result.warning = `修复工作区已清理，本地修复分支仍保留：${branchName}`;
  }
  return result;
}

async function installWorktreeDependencies(dir) {
  const exists = async (name) => {
    try { await fsp.access(path.join(dir, name)); return true; } catch { return false; }
  };
  let command = null;
  if (await exists('pnpm-lock.yaml')) command = { name: 'pnpm', args: ['install', '--frozen-lockfile'] };
  else if (await exists('package-lock.json')) command = { name: 'npm', args: ['ci'] };
  else if (await exists('yarn.lock')) command = { name: 'yarn', args: ['install', '--frozen-lockfile'] };
  if (!command) return { skipped: true, reason: '未找到 lockfile，跳过依赖安装', command: '' };
  const result = await runProcess(command.name, command.args, { cwd: dir, timeoutMs: 15 * 60 * 1000, shell: true });
  if (result.status !== 0) {
    throw new Error(`依赖安装失败（${command.name} ${command.args.join(' ')}）：${cleanError(result)}`);
  }
  return { skipped: false, command: `${command.name} ${command.args.join(' ')}` };
}

function normalizeFix(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    worktreeDir: String(source.worktreeDir || ''),
    branch: String(source.branch || ''),
    sourceBranch: String(source.sourceBranch || ''),
    sourceRepo: String(source.sourceRepo || ''),
    remote: String(source.remote || ''),
    baseCommit: String(source.baseCommit || ''),
    sessionId: String(source.sessionId || ''),
    startedAt: String(source.startedAt || ''),
    stale: source.stale === true,
    dirty: source.dirty === true,
    reusedWorktree: source.reusedWorktree === true,
    usedLatest: source.usedLatest === true,
    installMode: String(source.installMode || ''),
    installCommand: String(source.installCommand || ''),
    installError: String(source.installError || ''),
  };
}

function cleanError(result) {
  if (!result) return '';
  if (result.auth) return 'gitcode CLI 未登录，请执行 gitcode auth login（或配置 GC_TOKEN）';
  const text = String(result.spawnError || result.stderr || result.stdout || '').trim();
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

function larkCliError(result) {
  const text = String(result?.spawnError || result?.stderr || result?.stdout || '').trim();
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

function collectText(result) {
  const parts = [];
  const visit = (value, depth = 0) => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') { parts.push(value); return; }
    if (typeof value === 'number' || typeof value === 'boolean') { parts.push(String(value)); return; }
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('请求体过大'));
        try { req.destroy?.(); } catch { /* ignore */ }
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

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function normalizeRuntimeConfig(raw, base) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const fallback = base && typeof base === 'object' ? base : {};
  const pickBool = (key, defaultValue) => {
    if (key in source) return source[key] !== false && source[key] !== 'false' && source[key] !== 0 && source[key] !== '0';
    if (key in fallback) return fallback[key] !== false && fallback[key] !== 'false' && fallback[key] !== 0 && fallback[key] !== '0';
    return defaultValue;
  };
  return {
    localRepoRoot: 'localRepoRoot' in source
      ? String(source.localRepoRoot ?? '').trim()
      : String(fallback.localRepoRoot ?? '').trim(),
    localPathTemplates: 'localPathTemplates' in source
      ? normalizePathTemplates(source.localPathTemplates)
      : normalizePathTemplates(fallback.localPathTemplates),
    pollIntervalSeconds: clampNumber(
      'pollIntervalSeconds' in source ? source.pollIntervalSeconds : fallback.pollIntervalSeconds,
      60, 10, 3600,
    ),
    autoAnalysis: pickBool('autoAnalysis', true),
    analysisTimeoutSeconds: clampNumber(
      'analysisTimeoutSeconds' in source ? source.analysisTimeoutSeconds : fallback.analysisTimeoutSeconds,
      600, 30, 3600,
    ),
    analysisModel: normalizeAnalysisModel('analysisModel' in source ? source.analysisModel : fallback.analysisModel),
    installDependencies: normalizeInstallDependencies('installDependencies' in source ? source.installDependencies : fallback.installDependencies),
  };
}

function normalizeInstallDependencies(raw) {
  const value = String(raw ?? '').trim();
  return ['on-demand', 'before-fix', 'never'].includes(value) ? value : 'on-demand';
}

function normalizeAnalysisModel(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
    const model = typeof raw.model === 'string' ? raw.model.trim() : '';
    return provider && model ? { provider, model } : null;
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    const slash = text.indexOf('/');
    if (slash > 0 && slash < text.length - 1) {
      return { provider: text.slice(0, slash), model: text.slice(slash + 1) };
    }
  }
  return null;
}

function normalizeFeishuConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const recipient = typeof source.recipient === 'string' ? source.recipient.trim() : '';
  const userId = typeof source.userId === 'string'
    ? source.userId.trim()
    : (/^ou_/.test(recipient) ? recipient : '');
  return {
    enabled: source.enabled === true,
    recipient: recipient || 'current-user',
    userId,
    identity: source.identity === 'user' ? 'user' : 'bot',
    notifyPipeline: source.notifyPipeline !== false,
    notifyReview: source.notifyReview !== false,
    maxItems: clampNumber(source.maxItems, 5, 1, 20),
    larkCliPath: typeof source.larkCliPath === 'string' ? source.larkCliPath.trim() : '',
    timeoutMs: clampNumber(source.timeoutMs, 30000, 3000, 120000),
  };
}

function normalizeNotify(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const item = (value) => {
    const obj = value && typeof value === 'object' ? value : {};
    return {
      fingerprint: typeof obj.fingerprint === 'string' ? obj.fingerprint : '',
      sentAt: typeof obj.sentAt === 'string' ? obj.sentAt : '',
      messageId: typeof obj.messageId === 'string' ? obj.messageId : '',
      chatId: typeof obj.chatId === 'string' ? obj.chatId : '',
      error: typeof obj.error === 'string' ? obj.error : '',
      lastAttemptAt: typeof obj.lastAttemptAt === 'string' ? obj.lastAttemptAt : '',
    };
  };
  return { pipeline: item(source.pipeline), review: item(source.review) };
}

function summarizeNotify(raw) {
  const source = normalizeNotify(raw);
  const item = (value) => ({
    fingerprint: value.fingerprint,
    sentAt: value.sentAt,
    messageId: value.messageId,
    chatId: value.chatId,
    error: value.error,
    lastAttemptAt: value.lastAttemptAt,
  });
  return { pipeline: item(source.pipeline), review: item(source.review) };
}

function messageOf(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
