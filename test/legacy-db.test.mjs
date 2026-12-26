import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore } from '../dist/store.js';

const LEGACY_TABLES = ['prs', 'pipeline_runs', 'comments', 'pr_analysis', 'analysis_items', 'notifications', 'meta', 'schema_migrations'];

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
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
  `);
  db.prepare('INSERT INTO schema_migrations VALUES (1)').run();
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('jsonMigrationDone', '1');
  const pr = { key: 'o/r#1', repo: 'o/r', title: 'PR title', state: '开启', author: 'a', url: 'u', headSha: 'abc', branch: 'feature', base: 'main', headRepo: 'o/r', headRepoUrl: 'ru' };
  db.prepare(`INSERT INTO prs VALUES ('o/r#1','o/r','PR title','开启','a','u','abc','feature','main','w','o/r','ru',?, '2026-01-01')`).run(JSON.stringify(pr));
  db.close();
}

function v2DocumentDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE tracker_state (
      id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, data_json TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
    );
  `);
  const state = {
    authError: '',
    updatedAt: '2026-12-17T10:00:00.000Z',
    prs: [{ key: 'o/r#2', repo: 'o/r', title: 'V2 PR', branch: 'topic', headSha: 'abc', state: 'open', number: 2 }]
  };
  db.prepare('INSERT INTO tracker_state VALUES (1, 2, ?, ?, ?)').run(JSON.stringify(state), JSON.stringify({ storageVersion: '2' }), state.updatedAt);
  db.close();
}

function setup(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const handles = [];
  t.after(() => {
    for (const handle of handles) {
      try {
        handle.close();
      } catch {
        /* already closed */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file: filePath(dir), track: handle => (handles.push(handle), handle) };
}

const filePath = dir => path.join(dir, 'state.db');

const tableNames = db =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map(row => row.name)
    .sort();

test('rejects a v1 relational database and leaves every table untouched', t => {
  const { dir, file, track } = setup(t, 'pr-tracker-v1-reject-');
  legacyDb(file);
  assert.throws(() => openStore(file), /旧版数据库（v1\/v2）不再受支持/);
  const db = track(new DatabaseSync(file, { readOnly: true }));
  assert.deepEqual(tableNames(db), [...LEGACY_TABLES].sort());
  assert.equal(db.prepare('SELECT value FROM meta WHERE key = ?').get('jsonMigrationDone').value, '1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM prs').get().n, 1);
  assert.ok(!tableNames(db).some(name => name.startsWith('tracker_')));
  assert.deepEqual(
    fs.readdirSync(dir).filter(name => name.endsWith('.bak')),
    []
  );
});

test('rejects a v2 tracker_state database and leaves the document untouched', t => {
  const { dir, file, track } = setup(t, 'pr-tracker-v2-reject-');
  v2DocumentDb(file);
  const beforeDb = new DatabaseSync(file, { readOnly: true });
  const before = JSON.stringify(beforeDb.prepare('SELECT * FROM tracker_state').all());
  beforeDb.close();
  assert.throws(() => openStore(file), /旧版数据库（v1\/v2）不再受支持/);
  const db = track(new DatabaseSync(file, { readOnly: true }));
  assert.deepEqual(tableNames(db), ['tracker_state']);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM tracker_state').all()), before);
  assert.ok(!tableNames(db).includes('tracker_prs'));
  assert.deepEqual(
    fs.readdirSync(dir).filter(name => name.endsWith('.bak')),
    []
  );
});
