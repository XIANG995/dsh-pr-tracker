import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openStore } from '../dist/store.js';

const CURRENT_TABLES = [
  'tracker_meta',
  'tracker_prs',
  'tracker_fixes',
  'tracker_pipelines',
  'tracker_pipeline_runs',
  'tracker_comments',
  'tracker_analysis',
  'tracker_analysis_items',
  'tracker_agent_suggestions',
  'tracker_notifications'
];

function databaseWithUnrelatedTables(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE prs (key TEXT PRIMARY KEY, data_json TEXT NOT NULL);
  `);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('oldFlag', '1');
  db.prepare('INSERT INTO prs VALUES (?, ?)').run('o/r#1', JSON.stringify({ key: 'o/r#1', title: 'old PR' }));
  db.close();
}

function databaseWithOtherTrackerData(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE tracker_state (
      id INTEGER PRIMARY KEY CHECK (id = 1), data_json TEXT NOT NULL
    );
  `);
  db.prepare('INSERT INTO tracker_state VALUES (1, ?)').run(JSON.stringify({ prs: [{ key: 'o/r#2' }] }));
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
  return {
    dir,
    file: path.join(dir, 'state.db'),
    track: handle => {
      handles.push(handle);
      return handle;
    }
  };
}

const tableNames = db =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map(row => row.name);

test('unrelated existing tables stay untouched while current tables are created', t => {
  const { dir, file, track } = setup(t, 'pr-tracker-existing-tables-');
  databaseWithUnrelatedTables(file);

  const store = track(openStore(file));
  assert.deepEqual(store.loadState().prs, []);
  store.close();

  const db = track(new DatabaseSync(file, { readOnly: true }));
  const tables = tableNames(db);
  for (const name of CURRENT_TABLES) assert.ok(tables.includes(name), `missing ${name}`);
  assert.equal(db.prepare('SELECT value FROM meta WHERE key = ?').get('oldFlag').value, '1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM prs').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tracker_meta').get().n, 0);
  assert.deepEqual(
    fs.readdirSync(dir).filter(name => name.endsWith('.bak')),
    []
  );
});

test('other tracker data is ignored while current tables start empty', t => {
  const { file, track } = setup(t, 'pr-tracker-existing-data-');
  databaseWithOtherTrackerData(file);
  const beforeDb = new DatabaseSync(file, { readOnly: true });
  const before = JSON.stringify(beforeDb.prepare('SELECT * FROM tracker_state').all());
  beforeDb.close();

  const store = track(openStore(file));
  assert.deepEqual(store.loadState().prs, []);
  store.close();

  const db = track(new DatabaseSync(file, { readOnly: true }));
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM tracker_state').all()), before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tracker_meta').get().n, 0);
});
