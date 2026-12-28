import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-pr-runtime-'));
const dataDir = path.join(temp, 'data');
const repoRoot = path.join(temp, 'repos');
await fs.mkdir(repoRoot, { recursive: true });
process.env.DSH_PR_TRACKER_DATA_DIR = dataDir;

const warnings = [];
const originalWarn = console.warn;
console.warn = (...args) => {
  warnings.push(args.map(String).join(' '));
};
const cleanupFns = [];
let api;
const events = new Map();
let resolveStarted;
const modelLookupStarted = new Promise(resolve => (resolveStarted = resolve));
let releaseModelLookup;
const modelLookupGate = new Promise(resolve => (releaseModelLookup = resolve));

const ctx = {
  effect(fn) {
    const dispose = fn();
    if (typeof dispose === 'function') cleanupFns.push(dispose);
  },
  webServer: {
    register({ handler }) {
      api = handler;
      return () => {};
    }
  },
  interval: () => () => {},
  timeout: () => () => {},
  on(event, listener) {
    events.set(event, listener);
    return () => {};
  },
  sessionController: {
    async list() {
      return { items: [] };
    },
    async cancel() {},
    async prompt() {},
    async wait() {
      return {};
    }
  },
  workspaceRegistry: {
    list: () => [],
    resolveByPath: async () => null,
    create: async target => ({ id: 'workspace-1', path: target })
  },
  tools: {},
  agents: { get: () => null },
  llm: {
    async resolveCallConfig() {
      resolveStarted();
      await modelLookupGate;
    }
  }
};

function request(method, suffix, body) {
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
    Promise.resolve(api(req, res)).catch(error => {
      res.status = res.status || 599;
      res.body = { ok: false, throw: String(error) };
      resolve(res);
    });
  });
}

async function waitFor(check, label, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError}` : ''}`);
}

const emitCreate = (callId, number) => {
  events.get('tools/result')(
    {
      arguments: JSON.stringify({
        command: `gitcode pr create --title "feat: race ${number}" --head feat-race-${number} --base main`
      }),
      agent: { id: 'session-1' },
      callId,
      name: 'pwsh'
    },
    { content: [{ type: 'text', text: `Created PR https://gitcode.com/example/repo/pull/${number}` }] }
  );
};

try {
  const { apply, inject } = await import('../dist/runtime.js');
  assert.ok(inject.includes('std:timer'), 'runtime must request the host timer service');
  assert.ok(!inject.includes('timer'), 'runtime must not wait for the removed timer service name');
  const { openStore } = await import('../dist/store.js');
  const { DB_FILE, CONFIG_FILE } = await import('../dist/locations.js');
  assert.equal(DB_FILE, path.join(dataDir, 'pr-tracker.db'));
  apply(ctx, {});

  let response = await request('GET', '/state');
  assert.equal(response.status, 200);
  assert.equal(response.body.state.configured, false);
  assert.deepEqual(response.body.state.prs, []);

  response = await request('POST', '/config', { localRepoRoot: repoRoot });
  assert.equal(response.status, 200);
  assert.equal(response.body.config.localRepoRoot, repoRoot);

  // Two distinct create results race for the same state document. A repeated
  // delivery of the first call must not add a second row or overwrite fields.
  emitCreate('call-1', 42);
  emitCreate('call-2', 43);
  await waitFor(async () => {
    const current = await request('GET', '/state');
    return current.status === 200 && current.body.state.prs.length === 2;
  }, 'two concurrent listener inserts');
  emitCreate('call-1', 42);
  await waitFor(async () => {
    try {
      return (await fs.readFile(path.join(dataDir, 'listener.jsonl'), 'utf8')).includes('"stage":"deduplicated"');
    } catch {
      return false;
    }
  }, 'duplicate create delivery to be deduplicated');
  response = await request('GET', '/state');
  assert.deepEqual(
    response.body.state.prs.map(pr => pr.key).sort(),
    ['example/repo#42', 'example/repo#43']
  );

  // Hold an admitted request in asynchronous model validation, then dispose.
  const pendingConfig = request('POST', '/config', { analysisModel: 'test/model' });
  await modelLookupStarted;
  // Invoke synchronously (as a plugin host unload would), but do not await the
  // shutdown promise here: it is deliberately blocked on pendingConfig.
  const cleanupResults = cleanupFns
    .splice(0)
    .reverse()
    .map(fn => fn());

  // The runtime is already disposed even though the admitted request is still
  // in flight: new work is rejected instead of opening/closing storage again.
  response = await request('GET', '/state');
  assert.equal(response.status, 503);
  assert.equal(response.body.ok, false);
  emitCreate('call-after-dispose', 44);

  releaseModelLookup();
  response = await pendingConfig;
  assert.equal(response.status, 200);
  assert.equal(response.body.config.analysisModel.provider, 'test');
  assert.equal(response.body.config.analysisModel.model, 'model');
  await Promise.allSettled(cleanupResults);

  const savedConfig = JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8'));
  assert.equal(savedConfig.analysisModel.provider, 'test');
  const reopened = openStore(DB_FILE);
  try {
    const saved = reopened.loadState();
    assert.deepEqual(
      saved.prs.map(pr => pr.key).sort(),
      ['example/repo#42', 'example/repo#43'],
      'listener records survive shutdown and the late config commit is durable'
    );
  } finally {
    reopened.close();
  }
  assert.deepEqual(warnings, [], 'lifecycle must not report storage or shutdown errors');
  process.stdout.write('[runtime-harness] lifecycle, listener concurrency and shutdown passed\n');
} finally {
  console.warn = originalWarn;
  await fs.rm(temp, { recursive: true, force: true });
}
