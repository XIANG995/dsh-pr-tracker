import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../dist/store.js';

const key = 'example/repo#1';
const startedAt = '2026-12-26T08:00:00.000Z';

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-analysis-history-'));
  return { dbFile: path.join(dir, 'tracker.db'), dir };
}

function baseState(analysis) {
  return {
    authError: '',
    updatedAt: startedAt,
    prs: [{ key, title: 'keep latest', comments: [{ id: 'c1', body: 'fix', resolved: false }], ...(analysis ? { analysis } : {}) }]
  };
}

function startTransaction(runId) {
  return {
    start: {
      runId,
      prKey: key,
      trigger: 'manual',
      startedAt,
      fingerprint: 'fp-1',
      headSha: 'abc123',
      comments: [{ id: 'c1', body: 'fix', resolved: false }]
    }
  };
}

test('analysis history is committed with state and keeps the latest visible result', () => {
  const { dbFile, dir } = tempDb();
  try {
    let store = openStore(dbFile);
    const runId = 'run-success';
    store.saveState(baseState({ status: 'running', fingerprint: 'fp-1', summary: 'previous', items: [{ commentId: 'c1', verdict: 'no-fix', reason: 'previous', suggestion: '' }] }), startTransaction(runId));
    let rows = store.db.prepare('SELECT status, pr_key, trigger, comments_json FROM tracker_analysis_runs WHERE run_id = ?').all(runId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'running');
    assert.equal(rows[0].pr_key, key);
    assert.equal(rows[0].trigger, 'manual');
    assert.equal(JSON.parse(rows[0].comments_json).length, 1);
    let saved = store.loadState().prs.find(pr => pr.key === key);
    assert.equal(saved.analysis.summary, 'previous');

    const analysis = {
      status: 'done',
      fingerprint: 'fp-2',
      summary: 'new result',
      items: [{ commentId: 'c1', verdict: 'needs-fix', reason: 'new reason', suggestion: 'new suggestion' }],
      suggestions: [{ commentId: 'c1', verdict: 'needs-fix', reason: 'new reason', suggestion: 'new suggestion', resolved: false, updatedAt: startedAt }]
    };
    store.saveState(baseState(analysis), {
      finish: {
        runId,
        status: 'done',
        finishedAt: '2026-12-26T08:01:00.000Z',
        fingerprint: 'fp-2',
        headSha: 'abc123',
        sourceCommit: 'commit-1',
        sessionId: 'session-1',
        model: 'provider/model',
        summary: 'new result',
        error: '',
        items: [{ commentId: 'c1', verdict: 'needs-fix', reason: 'new reason', suggestion: 'new suggestion' }]
      }
    });
    store.close();

    store = openStore(dbFile);
    saved = store.loadState().prs.find(pr => pr.key === key);
    assert.equal(saved.analysis.summary, 'new result');
    assert.deepEqual(saved.analysis.items, analysis.items);
    assert.deepEqual(saved.analysis.suggestions, analysis.suggestions);
    assert.equal(Object.hasOwn(saved, 'analysisRuns'), false);
    assert.equal(Object.hasOwn(saved, 'analysisHistory'), false);
    const run = store.db.prepare('SELECT status, finished_at, source_commit, session_id, model, summary, error FROM tracker_analysis_runs WHERE run_id = ?').get(runId);
    assert.deepEqual(
      [run.status, run.finished_at, run.source_commit, run.session_id, run.model, run.summary, run.error],
      ['done', '2026-12-26T08:01:00.000Z', 'commit-1', 'session-1', 'provider/model', 'new result', '']
    );
    const items = store.db
      .prepare('SELECT ordinal, comment_id, verdict, reason, suggestion FROM tracker_analysis_run_items WHERE run_id = ? ORDER BY ordinal')
      .all(runId);
    assert.deepEqual(
      items.map(item => ({ ...item })),
      [{ ordinal: 0, comment_id: 'c1', verdict: 'needs-fix', reason: 'new reason', suggestion: 'new suggestion' }]
    );
    assert.equal(store.count('analysis_runs'), 1);
    assert.equal(store.count('analysis_run_items'), 1);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opening the database cancels an interrupted run without touching the latest result', () => {
  const { dbFile, dir } = tempDb();
  try {
    const analysis = {
      status: 'running',
      fingerprint: 'fp-1',
      summary: 'latest good result',
      items: [{ commentId: 'c1', verdict: 'needs-fix', reason: 'keep me', suggestion: 'fix it' }],
      suggestions: [{ commentId: 'c1', verdict: 'needs-fix', reason: 'keep me', suggestion: 'fix it', resolved: false, updatedAt: startedAt }]
    };
    let store = openStore(dbFile);
    store.saveState(baseState(analysis), startTransaction('run-interrupted'));
    store.close();

    store = openStore(dbFile);
    const run = store.db.prepare('SELECT status, finished_at, error FROM tracker_analysis_runs WHERE run_id = ?').get('run-interrupted');
    assert.equal(run.status, 'cancelled');
    assert.ok(run.finished_at);
    assert.match(run.error, /服务重启/);
    const saved = store.loadState().prs.find(pr => pr.key === key);
    assert.equal(saved.analysis.summary, 'latest good result');
    assert.deepEqual(saved.analysis.items, analysis.items);
    assert.deepEqual(saved.analysis.suggestions, analysis.suggestions);
    assert.equal(store.count('analysis_runs'), 1);
    assert.equal(store.count('analysis_run_items'), 0);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed history write rolls back the visible state update', () => {
  const { dbFile, dir } = tempDb();
  try {
    const store = openStore(dbFile);
    store.saveState(baseState({ status: 'done', fingerprint: 'fp-1', summary: 'before', items: [] }));
    assert.throws(() => {
      store.saveState(baseState({ status: 'done', fingerprint: 'fp-2', summary: 'must roll back', items: [] }), {
        start: {
          runId: 'run-bad-fk',
          prKey: 'missing/repo#9',
          trigger: 'manual',
          startedAt,
          fingerprint: 'fp-2',
          headSha: 'abc123',
          comments: []
        }
      });
    }, /FOREIGN KEY/);
    assert.equal(store.loadState().prs.find(pr => pr.key === key).analysis.summary, 'before');
    assert.equal(store.count('analysis_runs'), 0);
    assert.equal(store.count('analysis_run_items'), 0);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
