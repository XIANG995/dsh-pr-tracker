import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationService, withinRetryWindow } from '../dist/application/notification-service.js';
import { normalizeFeishuConfig } from '../dist/config.js';
import { SerialQueue } from '../dist/shared/serial-queue.js';

const KEY = 'example/repo#1';
const START = 1_800_000_000_000;

const emptyNotify = () => ({
  pipeline: { fingerprint: '', sentAt: '', messageId: '', chatId: '', error: '', lastAttemptAt: '' },
  review: { fingerprint: '', sentAt: '', messageId: '', chatId: '', error: '', lastAttemptAt: '' },
  mergeable: { fingerprint: '', sentAt: '', messageId: '', chatId: '', error: '', lastAttemptAt: '' }
});

function failedPipelinePr() {
  return {
    key: KEY,
    repo: 'example/repo',
    number: 1,
    title: 'test',
    url: 'https://gitcode.com/example/repo/merge_requests/1',
    state: 'open',
    branch: 'feat',
    base: 'main',
    headSha: 'abc',
    pipeline: {
      status: 'failed',
      runs: [{ id: 'run-1', runNumber: '1', name: 'build', status: 'failed', url: 'https://gitcode.com/example/repo/runs/1' }]
    },
    comments: [],
    commentsPulledAt: '2026-12-25T00:00:00.000Z',
    commentsError: '',
    analysis: { status: 'done', fingerprint: 'analysis-1', summary: '', items: [] },
    notify: emptyNotify()
  };
}

function mergeablePr() {
  return {
    ...failedPipelinePr(),
    platformMergeable: true,
    pipeline: { status: 'success', runs: [], error: '' }
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate, message = 'condition was not met') {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error(message);
}

function harness(initialPr, sendCard) {
  let now = START;
  let disposed = false;
  let touches = 0;
  let currentPr = initialPr;
  const queue = new SerialQueue();
  const service = new NotificationService({
    stateQueue: queue,
    findLivePr: key => (currentPr?.key === key ? currentPr : undefined),
    ensureNotify: target => target.notify,
    ensureAnalysis: target => target.analysis,
    touch: async () => {
      touches += 1;
    },
    isDisposed: () => disposed,
    autoAnalysisEnabled: () => false,
    feishu: normalizeFeishuConfig({ enabled: true, recipient: 'ou_test', userId: 'ou_test' }),
    lark: { sendCard },
    now: () => now,
    warn: () => {}
  });
  return {
    service,
    queue,
    current: () => currentPr,
    setPr(next) {
      currentPr = next;
    },
    advance(ms) {
      now += ms;
    },
    dispose() {
      disposed = true;
    },
    touches: () => touches
  };
}

test('notification evaluations for the same PR/kind are serialized and the live record is committed in the state transaction', async () => {
  const gate = deferred();
  const sent = [];
  const h = harness(failedPipelinePr(), async (...args) => {
    sent.push(args);
    return gate.promise;
  });

  const first = h.service.maybeNotifyPipeline(h.current());
  await waitFor(() => sent.length === 1);
  const second = h.service.maybeNotifyPipeline({ key: KEY });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 1, 'a queued evaluation must not send a duplicate while the first attempt is in flight');
  assert.equal(h.current().notify.pipeline.fingerprint, '', 'nothing is committed before the transport settles');

  gate.resolve({ ok: true, messageId: 'msg-1', chatId: 'chat-1', error: '' });
  await Promise.all([first, second]);
  const notify = h.current().notify.pipeline;
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1], 'p');
  assert.ok(sent[0][2]);
  assert.match(notify.fingerprint, /.+/);
  assert.equal(notify.messageId, 'msg-1');
  assert.equal(notify.chatId, 'chat-1');
  assert.equal(notify.error, '');
  assert.equal(notify.sentAt, new Date(START).toISOString());
  assert.ok(h.touches() >= 2, 'attempt time and delivered fingerprint are durable commits');
});

test('failed notification retries only after the full five-minute window', async () => {
  let attempts = 0;
  const h = harness(failedPipelinePr(), async () => {
    attempts += 1;
    return attempts === 1
      ? { ok: false, messageId: '', chatId: '', error: 'network down' }
      : { ok: true, messageId: 'msg-2', chatId: 'chat-1', error: '' };
  });

  await h.service.maybeNotifyPipeline(h.current());
  assert.equal(attempts, 1);
  assert.equal(h.current().notify.pipeline.error, 'network down');
  await h.service.maybeNotifyPipeline(h.current());
  assert.equal(attempts, 1, 'retry is suppressed immediately after a failure');

  h.advance(5 * 60 * 1000 - 1);
  await h.service.maybeNotifyPipeline(h.current());
  assert.equal(attempts, 1, 'retry is still suppressed one millisecond before the window closes');

  h.advance(1);
  await h.service.maybeNotifyPipeline(h.current());
  assert.equal(attempts, 2, 'the attempt timestamp is based on the injected clock');
  assert.equal(h.current().notify.pipeline.messageId, 'msg-2');
  assert.equal(h.current().notify.pipeline.error, '');

  assert.equal(withinRetryWindow(new Date(START).toISOString(), START + 5 * 60 * 1000 - 1), true);
  assert.equal(withinRetryWindow(new Date(START).toISOString(), START + 5 * 60 * 1000), false);
  assert.equal(withinRetryWindow('not-a-date', START), false);
});

test('mergeable notification waits thirty seconds for the same head and sends only once', async () => {
  let attempts = 0;
  const h = harness(mergeablePr(), async () => {
    attempts += 1;
    return { ok: true, messageId: 'msg-m', chatId: 'chat-1', error: '' };
  });

  await h.service.maybeNotifyMergeable(h.current());
  assert.equal(attempts, 0, 'first observation only starts the confirmation interval');
  h.advance(29_999);
  await h.service.maybeNotifyMergeable(h.current());
  assert.equal(attempts, 0);
  h.advance(1);
  await h.service.maybeNotifyMergeable(h.current());
  assert.equal(attempts, 1);
  assert.equal(h.current().notify.mergeable.sentAt, new Date(START + 30_000).toISOString());
  await h.service.maybeNotifyMergeable(h.current());
  assert.equal(attempts, 1, 'a delivered fingerprint suppresses duplicates');
});

test('an in-flight send cannot write into a deleted and re-created record with the same key', async () => {
  const gate = deferred();
  let attempts = 0;
  const h = harness(failedPipelinePr(), async () => {
    attempts += 1;
    return attempts === 1
      ? gate.promise
      : { ok: true, messageId: 'msg-new', chatId: 'chat-1', error: '' };
  });

  const oldRecord = h.current();
  const first = h.service.maybeNotifyPipeline(oldRecord);
  await waitFor(() => attempts === 1);
  h.setPr(null);
  h.service.invalidate(KEY); // the deletion path resets attempt ownership while holding stateQueue
  h.service.resetReady(oldRecord);
  const newRecord = failedPipelinePr();
  h.setPr(newRecord);
  gate.resolve({ ok: true, messageId: 'msg-old', chatId: 'chat-1', error: '' });
  await first;

  assert.deepEqual(newRecord.notify.pipeline, emptyNotify().pipeline, 'a stale outcome must not touch the new record');
  await h.service.maybeNotifyPipeline(newRecord);
  assert.equal(attempts, 2, 'the re-added PR can be notified under its new attempt generation');
  assert.equal(newRecord.notify.pipeline.messageId, 'msg-new');
  assert.equal(newRecord.notify.pipeline.messageId === oldRecord.notify.pipeline.messageId, false);
});

test('shutdown blocks new notifications but drains an admitted send into the still-open record', async () => {
  const gate = deferred();
  let attempts = 0;
  const h = harness(failedPipelinePr(), async () => {
    attempts += 1;
    return gate.promise;
  });

  const first = h.service.maybeNotifyPipeline(h.current());
  await waitFor(() => attempts === 1);
  assert.ok(h.service.pending().length >= 1);
  h.dispose();
  await h.service.maybeNotifyPipeline(h.current());
  assert.equal(attempts, 1, 'no send is admitted after disposal');

  gate.resolve({ ok: true, messageId: 'msg-drain', chatId: 'chat-1', error: '' });
  await first;
  await Promise.all(h.service.pending());
  assert.equal(h.current().notify.pipeline.messageId, 'msg-drain');
  await waitFor(() => h.service.pending().length === 0, 'completed notification jobs must leave the drain set');
  await h.queue.close();
});
