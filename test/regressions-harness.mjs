import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const scenario = process.argv[2];
const temp = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-pr-${scenario}-`));

function request(handler, method, suffix, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = `/pr-tracker/api${suffix}`;
  return new Promise(resolve => {
    const res = {
      headersSent: false,
      status: 0,
      body: null,
      writeHead(status) {
        this.status = status;
        this.headersSent = true;
      },
      end(chunk) {
        const text = chunk ? String(chunk) : '';
        try {
          this.body = text ? JSON.parse(text) : null;
        } catch {
          this.body = text;
        }
        resolve(this);
      }
    };
    Promise.resolve()
      .then(() => handler(req, res))
      .catch(error => {
        res.status = res.status || 599;
        res.body = { ok: false, thrown: String(error) };
        resolve(res);
      });
  });
}

async function waitFor(check, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function createFakeGitcode(commentsFile) {
  const bin = path.join(temp, 'bin');
  await fs.mkdir(bin, { recursive: true });
  const body = [
    "const fs = require('node:fs');",
    "if (process.argv.includes('comments')) {",
    "  let payload = '[]';",
    "  try { payload = fs.readFileSync(process.env.DSH_PR_TEST_COMMENTS || '', 'utf8').trim() || '[]'; } catch {}",
    '  fs.writeSync(1, payload);',
    '  process.exit(0);',
    '}',
    'process.exit(1);'
  ].join('\n');
  if (process.platform === 'win32') {
    const executable = path.join(bin, 'gitcode.exe');
    try {
      await fs.link(process.execPath, executable);
    } catch {
      await fs.copyFile(process.execPath, executable);
    }
    // A copied node.exe treats the first argument, "pr", as its script. Drop a
    // matching script in the repository so the spawned command prints fixture
    // comments instead of trying to run the real GitCode CLI.
    await fs.writeFile(path.join(temp, 'work', 'repo', 'pr'), body, 'utf8');
  } else {
    await fs.writeFile(path.join(bin, 'gitcode'), `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  }
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH || ''}`;
  process.env.DSH_PR_TEST_COMMENTS = commentsFile;
}

async function setupRuntime(wait) {
  const dataDir = path.join(temp, 'data');
  const workDir = path.join(temp, 'work');
  const repoPath = path.join(workDir, 'repo');
  await fs.mkdir(repoPath, { recursive: true });
  process.env.DSH_PR_TRACKER_DATA_DIR = dataDir;

  git(repoPath, 'init');
  git(repoPath, 'config', 'user.email', 'test@example.com');
  git(repoPath, 'config', 'user.name', 'Tracker Test');
  await fs.writeFile(path.join(repoPath, 'src.txt'), 'initial\n', 'utf8');
  git(repoPath, 'add', 'src.txt');
  git(repoPath, 'commit', '-m', 'initial');
  git(repoPath, 'branch', '-M', 'feature');
  const headSha = git(repoPath, 'rev-parse', 'HEAD');

  const key = 'example/repo#1';
  const c1 = { id: 'c1', author: 'atomgit-bot', body: 'P2 please fix this issue', type: 'discussion', resolved: false };
  const c2 = { id: 'c2', author: 'atomgit-bot', body: 'P2 a newly posted issue to fix', type: 'discussion', resolved: false };
  const commentsFile = path.join(temp, 'fake-comments.json');
  await fs.writeFile(commentsFile, JSON.stringify([c1]), 'utf8');
  const initial = {
    key,
    repo: 'example/repo',
    repoName: 'repo',
    number: 1,
    title: 'runtime regression',
    state: 'open',
    author: 'tester',
    branch: 'feature',
    base: 'main',
    headSha,
    url: 'https://gitcode.com/example/repo/pull/1',
    createdAt: '2026-12-01T00:00:00.000Z',
    repoPath,
    cwd: repoPath,
    comments: [c1]
  };

  const { apply, inject } = await import('../dist/runtime.js');
  assert.ok(inject.includes('std:timer'), 'runtime must request the host timer service');
  assert.ok(!inject.includes('timer'), 'runtime must not wait for the removed timer service name');
  const { openStore } = await import('../dist/store.js');
  const { DB_FILE, CONFIG_FILE } = await import('../dist/locations.js');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(
    CONFIG_FILE,
    JSON.stringify({ localRepoRoot: workDir, installDependencies: 'never', pollIntervalSeconds: 3600, autoAnalysis: false }),
    'utf8'
  );
  const seed = openStore(DB_FILE);
  seed.saveState({ prs: [initial], authError: '', updatedAt: '2026-12-01T00:00:00.000Z' });
  seed.close();

  const cleanups = [];
  let api;
  const ctx = {
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') cleanups.push(dispose);
    },
    webServer: {
      register({ handler }) {
        api = handler;
        return () => {};
      }
    },
    interval: () => () => {},
    timeout: () => () => {},
    on: () => () => {},
    sessionController: {
      list: async () => ({ items: [] }),
      create: async () => ({ sessionId: 'session-1' }),
      prompt: async () => {},
      wait,
      cancel: async () => {}
    },
    workspaceRegistry: {
      list: () => [],
      resolveByPath: async () => null,
      create: async target => ({ id: 'workspace-1', path: target }),
      archiveSession: async () => {}
    },
    tools: {},
    agents: { get: () => null },
    llm: { resolveCallConfig: async () => {} }
  };
  apply(ctx, {});
  assert.ok(api, 'runtime did not register its API handler');
  const shutdown = async () => {
    for (const dispose of cleanups.splice(0).reverse()) {
      try {
        await dispose();
      } catch {
        /* keep tearing down the rest */
      }
    }
    await waitFor(async () => (await request(api, 'GET', '/state')).status === 503, 'runtime disposal', 10000).catch(() => {});
  };
  return { key, c1, c2, commentsFile, api, shutdown };
}

async function runRefreshScenario() {
  const runtime = await setupRuntime(async () => ({ reason: 'idle', output: { records: [] } }));
  const { api, key } = runtime;
  try {
    const initial = await request(api, 'GET', '/state');
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.state.prs[0].key, key);

    const original = globalThis.structuredClone;
    let inject = true;
    globalThis.structuredClone = (value, options) => {
      if (inject && value && typeof value === 'object' && !Array.isArray(value) && value.key === key && Array.isArray(value.comments)) {
        inject = false;
        throw new Error('injected PR snapshot failure');
      }
      return original(value, options);
    };
    try {
      const failed = await request(api, 'POST', '/refresh', {});
      assert.equal(inject, false, 'the injected snapshot failure was never reached');
      assert.equal(failed.status, 500, JSON.stringify(failed.body));
      assert.match(failed.body.error, /injected PR snapshot failure/);

      // The failed cycle must release its slot, so an immediate explicit retry
      // runs a fresh pass instead of joining the already-failed promise.
      const recovered = await request(api, 'POST', '/refresh', {});
      assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
      assert.equal(recovered.body.ok, true);
    } finally {
      globalThis.structuredClone = original;
    }
    console.log('[regressions-harness] refresh failure is reported and the next refresh recovers');
  } finally {
    await runtime.shutdown();
  }
}

async function runAnalysisScenario() {
  let waitStarted;
  const started = new Promise(resolve => (waitStarted = resolve));
  let release;
  const gate = new Promise(resolve => (release = resolve));
  let waitCalls = 0;
  const runtime = await setupRuntime(async () => {
    waitCalls += 1;
    waitStarted();
    await gate;
    const raw = {
      summary: 'one reviewed comment',
      items: [{ commentId: 'c1', verdict: 'needs-fix', reason: 'reviewed before the pull', suggestion: '' }]
    };
    return {
      reason: 'idle',
      output: {
        records: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: JSON.stringify(raw) }] } } }]
      }
    };
  });
  await createFakeGitcode(runtime.commentsFile);
  const { api, key, c1, c2, commentsFile } = runtime;
  const detailUrl = `/pr?key=${encodeURIComponent(key)}`;
  try {
    const initial = await request(api, 'GET', detailUrl);
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.deepEqual(initial.body.pr.comments.map(comment => comment.id), [c1.id]);

    const startedRequest = await request(api, 'POST', '/analyze', { key });
    assert.equal(startedRequest.status, 200, JSON.stringify(startedRequest.body));
    await Promise.race([
      started,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('analysis did not reach session wait')), 8000);
        timer.unref();
      })
    ]);

    // The model evaluated c1, but while it is still working a pull replaces the
    // live review comments with c2. c1's verdict must not survive the commit.
    await fs.writeFile(commentsFile, JSON.stringify([c2]), 'utf8');
    const pulled = await request(api, 'POST', '/pull', { key });
    assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
    assert.equal(pulled.body.ok, true);
    assert.deepEqual(pulled.body.pr.comments.map(comment => comment.id), [c2.id]);
    release();

    await waitFor(
      async () => {
        const current = await request(api, 'GET', detailUrl);
        return current.status === 200 && ['done', 'error'].includes(current.body.pr.analysis.status);
      },
      'analysis completion',
      8000
    );
    const completed = await request(api, 'GET', detailUrl);
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    const pr = completed.body.pr;
    assert.equal(pr.analysis.status, 'done', pr.analysis.error || JSON.stringify(pr.analysis));
    assert.deepEqual(pr.comments.map(comment => comment.id), [c2.id]);
    assert.deepEqual(
      pr.analysis.items.map(item => [item.commentId, item.verdict]),
      [[c2.id, 'uncertain']]
    );
    assert.ok(waitCalls >= 1);
    console.log('[regressions-harness] analysis result is reconciled with live comments');
  } finally {
    release();
    await runtime.shutdown();
  }
}

async function runSuggestionsScenario() {
  let waitCalls = 0;
  let secondStarted;
  const secondStartedPromise = new Promise(resolve => (secondStarted = resolve));
  let releaseSecond;
  const secondGate = new Promise(resolve => (releaseSecond = resolve));
  const analysisResult = raw => ({
    reason: 'idle',
    output: {
      records: [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: JSON.stringify(raw) }] } } }]
    }
  });
  const runtime = await setupRuntime(async () => {
    waitCalls += 1;
    if (waitCalls === 1) {
      return analysisResult({
        summary: 'first reviewed comment',
        items: [{ commentId: 'c1', verdict: 'needs-fix', reason: reason1, suggestion: suggestion1 }]
      });
    }
    if (waitCalls === 2) {
      secondStarted();
      await secondGate;
      return analysisResult({
        summary: 'second reviewed comment',
        items: [{ commentId: 'c2', verdict: 'no-fix', reason: reason2, suggestion: suggestion2 }]
      });
    }
    return { reason: 'idle', output: { records: [] } };
  });
  await createFakeGitcode(runtime.commentsFile);
  const { api, key, c1, c2, commentsFile } = runtime;
  const detailUrl = `/pr?key=${encodeURIComponent(key)}`;
  const reason1 = `第一轮完整依据\n${'不截断'.repeat(400)}`;
  const suggestion1 = '修改 `src.txt`，并保留完整建议\n第二行';
  const reason2 = '第二轮对 c2 的判断依据';
  const suggestion2 = '无需修改，仅补充说明';
  const readDetail = async () => {
    const response = await request(api, 'GET', detailUrl);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.pr;
  };
  const readSuggestion = (pr, commentId) => {
    const suggestion = pr.analysis.suggestions.find(item => item.commentId === commentId);
    assert.ok(suggestion, `missing suggestion for ${commentId}`);
    return suggestion;
  };
  try {
    // Both comments are live and unresolved before the first analysis.
    await fs.writeFile(commentsFile, JSON.stringify([c1, c2]), 'utf8');
    let pulled = await request(api, 'POST', '/pull', { key });
    assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
    assert.deepEqual(pulled.body.pr.comments.map(comment => comment.id), ['c1', 'c2']);

    let started = await request(api, 'POST', '/analyze', { key });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await waitFor(async () => (await readDetail()).analysis.status === 'done', 'first suggestion analysis', 8000);
    let pr = await readDetail();
    assert.deepEqual(
      pr.analysis.items.map(item => [item.commentId, item.verdict]),
      [
        ['c1', 'needs-fix'],
        ['c2', 'uncertain']
      ]
    );
    // Only the comment actually returned by the agent gets a durable suggestion;
    // the uncertain item for c2 is a display placeholder, not a stored result.
    assert.equal(pr.analysis.suggestions.length, 1);
    let c1Suggestion = readSuggestion(pr, 'c1');
    assert.equal(c1Suggestion.verdict, 'needs-fix');
    assert.equal(c1Suggestion.reason, reason1);
    assert.equal(c1Suggestion.suggestion, suggestion1);
    assert.equal(c1Suggestion.resolved, false);
    assert.ok(c1Suggestion.updatedAt);
    const firstUpdatedAt = c1Suggestion.updatedAt;

    await new Promise(resolve => setTimeout(resolve, 5));
    await fs.writeFile(commentsFile, JSON.stringify([{ ...c1, resolved: true }, c2]), 'utf8');
    pulled = await request(api, 'POST', '/pull', { key });
    assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
    assert.equal(pulled.body.pr.comments.find(comment => comment.id === 'c1').resolved, true);
    pr = await readDetail();
    c1Suggestion = readSuggestion(pr, 'c1');
    assert.equal(c1Suggestion.resolved, true);
    assert.equal(c1Suggestion.verdict, 'needs-fix');
    assert.equal(c1Suggestion.reason, reason1);
    assert.equal(c1Suggestion.suggestion, suggestion1);
    assert.notEqual(c1Suggestion.updatedAt, firstUpdatedAt);
    const resolvedUpdatedAt = c1Suggestion.updatedAt;

    started = await request(api, 'POST', '/analyze', { key });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await Promise.race([
      secondStartedPromise,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('second suggestion analysis did not reach session wait')), 8000);
        timer.unref();
      })
    ]);
    pr = await readDetail();
    assert.deepEqual(
      pr.analysis.items.map(item => [item.commentId, item.verdict]),
      [
        ['c1', 'needs-fix'],
        ['c2', 'uncertain']
      ]
    );
    assert.equal(pr.analysis.summary, 'first reviewed comment');
    assert.equal(pr.analysis.suggestions.length, 1);
    c1Suggestion = readSuggestion(pr, 'c1');
    assert.equal(c1Suggestion.resolved, true);
    assert.equal(c1Suggestion.reason, reason1);
    assert.equal(c1Suggestion.updatedAt, resolvedUpdatedAt);

    releaseSecond();
    await waitFor(
      async () => {
        const current = await readDetail();
        return waitCalls >= 2 && ['done', 'error'].includes(current.analysis.status);
      },
      'second suggestion analysis',
      8000
    );
    pr = await readDetail();
    assert.equal(pr.analysis.status, 'done', pr.analysis.error || JSON.stringify(pr.analysis));
    assert.deepEqual(
      pr.analysis.items.map(item => [item.commentId, item.verdict]),
      [['c2', 'no-fix']]
    );
    assert.equal(pr.analysis.suggestions.length, 2);
    const firstAfter = readSuggestion(pr, 'c1');
    assert.equal(firstAfter.reason, reason1);
    assert.equal(firstAfter.suggestion, suggestion1);
    assert.equal(firstAfter.resolved, true);
    assert.equal(firstAfter.updatedAt, resolvedUpdatedAt);
    let c2Suggestion = readSuggestion(pr, 'c2');
    assert.equal(c2Suggestion.verdict, 'no-fix');
    assert.equal(c2Suggestion.reason, reason2);
    assert.equal(c2Suggestion.suggestion, suggestion2);
    assert.equal(c2Suggestion.resolved, false);
    assert.ok(c2Suggestion.updatedAt);
    const c2UpdatedAt = c2Suggestion.updatedAt;

    // A manual repair choice changes the comment decision only; the durable
    // agent judgment keeps its original verdict and text.
    const decided = await request(api, 'POST', '/decision', { key, commentId: c2.id, decision: 'needs-fix' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.pr.comments.find(comment => comment.id === c2.id).decision, 'needs-fix');
    pr = await readDetail();
    c2Suggestion = readSuggestion(pr, 'c2');
    assert.equal(c2Suggestion.verdict, 'no-fix');
    assert.equal(c2Suggestion.reason, reason2);
    assert.equal(c2Suggestion.suggestion, suggestion2);
    assert.equal(c2Suggestion.resolved, false);
    assert.equal(c2Suggestion.updatedAt, c2UpdatedAt);

    // Removing a comment from the latest pull must not erase its suggestion.
    await fs.writeFile(commentsFile, JSON.stringify([c2]), 'utf8');
    pulled = await request(api, 'POST', '/pull', { key });
    assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
    assert.deepEqual(pulled.body.pr.comments.map(comment => comment.id), ['c2']);
    pr = await readDetail();
    assert.equal(pr.analysis.suggestions.length, 2);
    assert.equal(readSuggestion(pr, 'c1').reason, reason1);

    // A later failed analysis keeps the last successful result and every
    // previously stored suggestion untouched.
    started = await request(api, 'POST', '/analyze', { key });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    await waitFor(async () => (await readDetail()).analysis.status === 'error', 'failed suggestion analysis', 8000);
    pr = await readDetail();
    assert.equal(pr.analysis.status, 'error');
    assert.ok(pr.analysis.error);
    assert.deepEqual(
      pr.analysis.items.map(item => [item.commentId, item.verdict]),
      [['c2', 'no-fix']]
    );
    assert.equal(pr.analysis.summary, 'second reviewed comment');
    assert.equal(pr.analysis.suggestions.length, 2);
    assert.deepEqual(readSuggestion(pr, 'c1'), firstAfter);
    assert.deepEqual(readSuggestion(pr, 'c2'), c2Suggestion);

    // With no unresolved review comments the requested run is recorded as
    // skipped and the last successful result stays visible.
    await fs.writeFile(commentsFile, JSON.stringify([{ ...c2, resolved: true }]), 'utf8');
    pulled = await request(api, 'POST', '/pull', { key });
    assert.equal(pulled.status, 200, JSON.stringify(pulled.body));
    started = await request(api, 'POST', '/analyze', { key });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    pr = await readDetail();
    assert.equal(pr.analysis.status, 'done');
    assert.equal(pr.analysis.summary, 'second reviewed comment');
    assert.deepEqual(
      pr.analysis.items.map(item => [item.commentId, item.verdict]),
      [['c2', 'no-fix']]
    );

    // The durable rows contain both the visible latest result and hidden runs.
    const { openStore } = await import('../dist/store.js');
    const { DB_FILE } = await import('../dist/locations.js');
    const stored = openStore(DB_FILE);
    try {
      const savedPr = stored.loadState().prs.find(item => item.key === key);
      assert.deepEqual(savedPr.analysis.suggestions, pr.analysis.suggestions);
      assert.deepEqual(savedPr.analysis.items, pr.analysis.items);
      assert.equal(savedPr.analysis.summary, 'second reviewed comment');
      const runs = stored.db
        .prepare(
          'SELECT run_id, trigger, status, started_at, finished_at, summary, error, comments_json FROM tracker_analysis_runs WHERE pr_key = ? ORDER BY started_at, rowid'
        )
        .all(key);
      assert.equal(runs.length, 4);
      assert.deepEqual(
        runs.map(run => [run.trigger, run.status]),
        [
          ['manual', 'done'],
          ['manual', 'done'],
          ['manual', 'failed'],
          ['manual', 'skipped']
        ]
      );
      assert.ok(runs.every(run => run.started_at && run.finished_at));
      assert.deepEqual(
        runs.map(run => run.summary),
        ['first reviewed comment', 'second reviewed comment', '', '']
      );
      assert.deepEqual(
        runs.map(run => JSON.parse(run.comments_json).length),
        [2, 2, 1, 1]
      );
      assert.ok(runs[2].error);
      const firstItems = stored.db
        .prepare('SELECT comment_id, verdict, reason, suggestion FROM tracker_analysis_run_items WHERE run_id = ? ORDER BY ordinal')
        .all(runs[0].run_id);
      assert.deepEqual(
        firstItems.map(item => [item.comment_id, item.verdict]),
        [
          ['c1', 'needs-fix'],
          ['c2', 'uncertain']
        ]
      );
      assert.equal(firstItems[0].reason, reason1);
      assert.equal(firstItems[0].suggestion, suggestion1);
      const secondItems = stored.db
        .prepare('SELECT comment_id, verdict FROM tracker_analysis_run_items WHERE run_id = ? ORDER BY ordinal')
        .all(runs[1].run_id);
      assert.deepEqual(
        secondItems.map(item => [item.comment_id, item.verdict]),
        [['c2', 'no-fix']]
      );
      assert.equal(
        stored.db.prepare('SELECT COUNT(*) AS total FROM tracker_analysis_run_items WHERE run_id = ?').get(runs[2].run_id).total,
        0
      );
      assert.equal(
        stored.db.prepare('SELECT COUNT(*) AS total FROM tracker_analysis_run_items WHERE run_id = ?').get(runs[3].run_id).total,
        0
      );
      const exposed = await readDetail();
      assert.equal(Object.hasOwn(exposed, 'analysisRuns'), false);
      assert.equal(Object.hasOwn(exposed, 'analysisHistory'), false);
    } finally {
      stored.close();
    }
    console.log('[regressions-harness] suggestions survive pulls, updates, restart-ready storage and failures');
  } finally {
    releaseSecond();
    await runtime.shutdown();
  }
}

async function runFixScenario() {
  const { createRequestHandler } = await import('../dist/server/routes.js');
  const { SerialQueue } = await import('../dist/shared/serial-queue.js');
  const { KeyedLock } = await import('../dist/shared/keyed-lock.js');
  const { normalizeFix } = await import('../dist/config.js');
  const key = 'example/repo#1';
  const pr = {
    key,
    number: 1,
    repo: 'example/repo',
    title: 'fix timing',
    branch: 'feature',
    repoPath: path.join(temp, 'repo'),
    cwd: path.join(temp, 'repo'),
    analysis: { status: 'idle' },
    fix: {},
    comments: [{ id: 'c1', isAi: true, isReview: true, decision: 'needs-fix', resolved: false }]
  };
  const currentConfig = { installDependencies: 'never' };
  const stateQueue = new SerialQueue();
  const configQueue = new SerialQueue();
  const resourceQueue = new SerialQueue();
  const prLocks = new KeyedLock();
  const analysisJobs = new Map();
  const installs = [];
  const prompts = [];
  const touches = [];
  let prepareStarted;
  const started = new Promise(resolve => (prepareStarted = resolve));
  let releasePrepare;
  const gate = new Promise(resolve => (releasePrepare = resolve));
  const ensureFix = target => {
    if (!target.fix) target.fix = normalizeFix(undefined);
    return target.fix;
  };
  const handler = createRequestHandler({
    apiPath: '/pr-tracker/api',
    dataDir: path.join(temp, 'data'),
    configFile: path.join(temp, 'config.json'),
    currentConfig,
    stateQueue,
    configQueue,
    prLocks,
    resourceQueue,
    analysisJobs,
    notifications: {},
    ensureLoaded: async () => {},
    snapshotState: () => ({ prs: [pr], authError: '', updatedAt: '' }),
    publicConfig: () => ({ ...currentConfig }),
    applyRuntimeConfig: () => {},
    validateConfigInput: async body => body,
    normalizeRuntimeConfig: raw => raw,
    isConfigured: () => true,
    pollOnce: async () => {},
    viewState: async () => ({ found: true, pr, state: { prs: [pr], authError: '', updatedAt: '' } }),
    readPrSnapshot: async () => structuredClone(pr),
    ensurePrLocalPath: async snapshot => snapshot.repoPath,
    findLivePr: target => (target === key ? pr : undefined),
    touch: async () => {
      touches.push(Date.now());
    },
    detailPr: target => target,
    resolveRepoPath: async () => pr.repoPath,
    refreshPrLocked: async () => ({ live: true, ok: true }),
    pullCommentsLocked: async () => ({ live: true, ok: true }),
    syncPrKey: async () => ({ live: true, ok: true }),
    refreshAll: async () => {},
    createPrRecord: () => pr,
    ensureNotify: target => (target.notify ||= {}),
    ensureAnalysis: target => (target.analysis ||= { status: 'idle' }),
    ensureFix,
    prKeys: () => [key],
    insertPrIfAbsent: async () => null,
    rollbackPendingPr: async () => null,
    removePrForDeletion: async () => null,
    maybeStartAnalysis: () => {},
    invalidateNotifyAttempts: () => {},
    reviewNotificationFingerprint: () => '',
    normalizeFix,
    parsePrRef: () => null,
    deleteLocalResources: async () => ({ ok: true }),
    cleanupFixWorktree: async () => ({ ok: true }),
    cleanupAnalysisWorktree: async () => {},
    ensureWorkspaceForRepo: async () => ({ id: 'workspace-1', path: path.join(temp, 'work') }),
    prepareFixWorktree: async () => {
      prepareStarted();
      await gate;
      return { dir: path.join(temp, 'work', '.worktrees', 'repo-pr1-fix'), branch: 'pr-fix-repo-1', commit: 'abc123' };
    },
    installWorktreeDependencies: async dir => {
      installs.push(dir);
      return { command: 'npm ci' };
    },
    buildFixPrompt: options => {
      prompts.push(options);
      return 'fix the selected comments';
    },
    startFixSession: async () => ({ ok: true, sessionId: 'session-1' }),
    cancelSession: async () => {}
  });

  try {
    const pending = request(handler, 'POST', '/fix', { key });
    await Promise.race([
      started,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('prepareFixWorktree was not reached')), 5000);
        timer.unref();
      })
    ]);
    // This is the same live config object the /config route updates. The
    // switch happens after /fix has started preparing, while it is awaiting
    // worktree preparation.
    currentConfig.installDependencies = 'before-fix';
    releasePrepare();
    const response = await pending;
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.ok, true);
    assert.equal(pr.fix.installMode, 'before-fix');
    assert.deepEqual(installs, [path.join(temp, 'work', '.worktrees', 'repo-pr1-fix')]);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].installDependencies, 'before-fix');
    assert.equal(ensureFix(pr).installCommand, 'npm ci');
    assert.equal(pr.fix.sessionId, 'session-1');
    assert.ok(touches.length > 0);
    console.log('[regressions-harness] fix uses the live install policy');
  } finally {
    releasePrepare();
  }
}

try {
  if (scenario === 'fix') await runFixScenario();
  else if (scenario === 'refresh') await runRefreshScenario();
  else if (scenario === 'analysis') await runAnalysisScenario();
  else if (scenario === 'suggestions') await runSuggestionsScenario();
  else throw new Error(`Unknown scenario: ${scenario}`);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
