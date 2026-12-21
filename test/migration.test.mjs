import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore } from '../dist/store.js';

function legacyDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE prs (key TEXT PRIMARY KEY, repo TEXT, title TEXT, state TEXT, author TEXT, url TEXT,
      head_sha TEXT, branch TEXT, base TEXT, workspace_dir TEXT, head_repo TEXT, head_repo_url TEXT,
      data_json TEXT NOT NULL, updated_at TEXT);
    CREATE TABLE pipeline_runs (pr_key TEXT NOT NULL, run_id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY(pr_key, run_id));
    CREATE TABLE comments (pr_key TEXT NOT NULL, comment_id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY(pr_key, comment_id));
    CREATE TABLE pr_analysis (pr_key TEXT PRIMARY KEY, worktree_dir TEXT, source_commit TEXT,
      used_latest INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL);
    CREATE TABLE analysis_items (pr_key TEXT NOT NULL, comment_id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY(pr_key, comment_id));
    CREATE TABLE notifications (pr_key TEXT NOT NULL, kind TEXT NOT NULL, fingerprint TEXT, sent_at TEXT,
      message_id TEXT, chat_id TEXT, error TEXT, last_attempt_at TEXT, PRIMARY KEY(pr_key, kind));
  `);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('jsonMigrationDone', '1');
  const pr = { key: 'o/r#1', repo: 'o/r', title: 'PR title', state: '开启', author: 'a', url: 'u', headSha: 'abc', branch: 'feature', base: 'main', headRepo: 'o/r', headRepoUrl: 'ru', extra: 'kept' };
  db.prepare(`INSERT INTO prs VALUES ('o/r#1','o/r','PR title','开启','a','u','abc','feature','main','w','o/r','ru',?, '2026-01-01')`).run(JSON.stringify(pr));
  db.prepare('INSERT INTO pipeline_runs VALUES (?, ?, ?)').run('o/r#1', 'r1', JSON.stringify({ id: 'r1', status: 'failed' }));
  db.prepare('INSERT INTO comments VALUES (?, ?, ?)').run('o/r#1', 'c1', JSON.stringify({ id: 'c1', body: 'fix' }));
  db.prepare(`INSERT INTO pr_analysis VALUES ('o/r#1','wt','deadbeef',1,?)`).run(JSON.stringify({ status: 'done', summary: 'S', items: [{ stale: true }] }));
  db.prepare('INSERT INTO analysis_items VALUES (?, ?, ?)').run('o/r#1', 'c1', JSON.stringify({ commentId: 'c1', verdict: 'must_fix' }));
  db.prepare('INSERT INTO notifications VALUES (?,?,?,?,?,?,?,?)').run('o/r#1', 'review', 'fp', 'now', 'm1', 'chat', '', 'later');
  db.close();
}

test('migrates old relational data once, with a backup and old API-equivalent shape', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-tracker-migration-'));
  const file = path.join(dir, 'state.db');
  let store;
  let reopened;
  const closeQuietly = target => {
    try {
      target?.close();
    } catch {
      /* already closed */
    }
  };
  t.after(() => {
    closeQuietly(store);
    closeQuietly(reopened);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  try {
    legacyDb(file);
    store = openStore(file);
    const state = store.loadState();
    assert.equal(state.updatedAt, '');
    assert.equal(state.authError, '');
    assert.equal(state.prs[0].extra, 'kept');
    assert.equal(state.prs[0].pipeline.runs[0].status, 'failed');
    assert.equal(state.prs[0].comments[0].body, 'fix');
    assert.equal(state.prs[0].analysis.worktreeDir, 'wt');
    assert.equal(state.prs[0].analysis.sourceCommit, 'deadbeef');
    assert.equal(state.prs[0].analysis.usedLatest, true);
    assert.deepEqual(state.prs[0].analysis.items, [{ commentId: 'c1', verdict: 'must_fix' }]);
    assert.equal(state.prs[0].notify.review.messageId, 'm1');
    assert.equal(store.getMeta('jsonMigrationDone'), '1');
    assert.equal(store.getMeta('storageVersion'), '2');
    assert.equal(store.count('pipeline_runs'), 1);
    assert.deepEqual(fs.readdirSync(dir).filter(name => name.endsWith('.bak')).length, 1);
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='prs'").get().n, 1);
    store.close();

    reopened = openStore(file);
    assert.equal(reopened.loadState().prs.length, 1);
    assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.bak')).length, 1);
    reopened.close();
  } finally {
    closeQuietly(reopened);
    closeQuietly(store);
  }
});

test('rejects a corrupt state document instead of silently emptying the database', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-tracker-corrupt-'));
  const file = path.join(dir, 'state.db');
  let store;
  t.after(() => {
    try {
      store?.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  try {
    store = openStore(file);
    store.saveState({ prs: [], updatedAt: '', authError: '' });
    store.db.prepare('UPDATE tracker_state SET data_json = ? WHERE id = 1').run('{bad');
    assert.throws(() => store.loadState());
  } finally {
    store?.close();
  }
});
