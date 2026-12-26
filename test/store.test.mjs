import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../dist/store.js';

function sampleState() {
  return {
    authError: '',
    updatedAt: '2026-12-17T10:00:00.000Z',
    prs: [
      {
        key: 'example/repo#261',
        repo: 'example/repo',
        owner: 'example',
        repoName: 'repo',
        number: 261,
        title: 'feat: sample',
        state: 'open',
        author: 'test-user',
        url: 'https://gitcode.com/example/repo/merge_requests/261',
        headSha: 'abc123',
        branch: 'feat-sample',
        base: 'main',
        cwd: 'D:\\work\\repo',
        repoPath: 'D:\\work\\repo',
        workspaceDir: 'D:\\work',
        headRepo: 'fork-owner/repo',
        headRepoUrl: 'https://gitcode.com/fork-owner/repo.git',
        fix: {
          worktreeDir: 'D:\\work\\.worktrees\\repo-pr261-fix',
          branch: 'pr-fix-repo-261',
          sessionId: 'session-1',
          dirty: false,
          stale: false
        },
        createdAt: '2026-12-17T09:00:00.000Z',
        recordedAt: '2026-12-17T09:00:00.000Z',
        lastRefreshedAt: '2026-12-17T09:30:00.000Z',
        error: '',
        pipelineHint: '',
        pipeline: {
          status: 'failed',
          updatedAt: '2026-12-17T09:30:00.000Z',
          error: '',
          runs: [
            { id: 'run-1', runNumber: '163', name: 'ut', status: 'failed', headSha: 'abc123', branch: 'feat-sample', url: 'https://gitcode.com/example/actions/runs/run-1' },
            { id: 'run-2', runNumber: '164', name: 'build', status: 'success', headSha: 'abc123', branch: 'feat-sample', url: 'https://gitcode.com/example/actions/runs/run-2' }
          ]
        },
        comments: [
          {
            id: 'c1',
            author: 'atomgit-bot',
            body: 'fix this',
            path: 'src/a.ts',
            line: '12',
            type: 'diff_comment',
            resolved: false,
            isAi: true,
            isReview: true,
            severity: 'P2',
            decision: 'needs-fix',
            manualDecision: false,
            isNew: true,
            fileUrl: 'https://example/a',
            commentUrl: 'https://example/c1',
            suggestion: 'rename'
          },
          {
            id: 'c2',
            author: 'atomgit-bot',
            body: 'ok',
            path: '',
            line: '',
            type: 'discussion',
            resolved: true,
            isAi: true,
            isReview: false,
            decision: 'ignored',
            manualDecision: true,
            isNew: false,
            fileUrl: '',
            commentUrl: ''
          }
        ],
        analysis: {
          status: 'done',
          fingerprint: 'fp-1',
          summary: '两处需要处理',
          sessionId: 'session-1',
          startedAt: '2026-12-17T09:31:00.000Z',
          finishedAt: '2026-12-17T09:32:00.000Z',
          error: '',
          worktreeDir: 'D:\\work\\.worktrees\\repo-pr261-analysis',
          sourceCommit: 'abc123',
          usedLatest: false,
          items: [{ commentId: 'c1', verdict: 'needs-fix', reason: '确实未重命名', suggestion: '改名为 b' }],
          suggestions: [
            {
              commentId: 'c1',
              verdict: 'needs-fix',
              reason: '确实未重命名',
              suggestion: '改名为 b',
              resolved: false,
              updatedAt: '2026-12-17T09:32:00.000Z'
            }
          ]
        },
        notify: {
          pipeline: { fingerprint: 'p-fp', sentAt: '2026-12-17T09:33:00.000Z', messageId: 'om_1', chatId: 'oc_1', error: '', lastAttemptAt: '2026-12-17T09:33:00.000Z' },
          review: { fingerprint: '', sentAt: '', messageId: '', chatId: '', error: 'failed', lastAttemptAt: '2026-12-17T09:34:00.000Z' }
        }
      }
    ]
  };
}

test('SQLite store persists and restores full PR state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  const input = sampleState();
  const store = openStore(dbPath);
  store.saveState(input);
  assert.equal(store.count('prs'), 1);
  assert.equal(store.count('pipeline_runs'), 2);
  assert.equal(store.count('comments'), 2);
  assert.equal(store.count('analysis_items'), 1);
  assert.equal(store.count('agent_suggestions'), 1);
  assert.equal(store.count('notifications'), 2);
  const loaded = store.loadState();
  assert.equal(loaded.authError, '');
  assert.equal(loaded.updatedAt, input.updatedAt);
  assert.deepEqual(loaded.prs[0].pipeline.runs, input.prs[0].pipeline.runs);
  assert.deepEqual(loaded.prs[0].comments, input.prs[0].comments);
  assert.deepEqual(loaded.prs[0].analysis, input.prs[0].analysis);
  assert.deepEqual(loaded.prs[0].notify, input.prs[0].notify);
  assert.equal(loaded.prs[0].title, 'feat: sample');
  assert.equal(loaded.prs[0].headSha, 'abc123');
  assert.equal(loaded.prs[0].workspaceDir, input.prs[0].workspaceDir);
  assert.equal(loaded.prs[0].headRepo, input.prs[0].headRepo);
  assert.equal(loaded.prs[0].headRepoUrl, input.prs[0].headRepoUrl);
  assert.equal(loaded.prs[0].fix.worktreeDir, input.prs[0].fix.worktreeDir);
  assert.equal(loaded.prs[0].fix.branch, input.prs[0].fix.branch);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SQLite store keeps data after reopening and supports replacement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  const first = openStore(dbPath);
  first.setMeta('startedBeforeFirstSave', 'yes');
  assert.equal(first.getMeta('startedBeforeFirstSave'), 'yes');
  assert.deepEqual(first.loadState(), { prs: [], authError: '', updatedAt: '' });
  first.saveState(sampleState());
  first.close();
  const second = openStore(dbPath);
  assert.equal(second.loadState().prs.length, 1);
  const next = { prs: [], authError: '', updatedAt: '2026-12-17T11:00:00.000Z' };
  second.saveState(next);
  assert.equal(second.count('prs'), 0);
  assert.equal(second.count('pipeline_runs'), 0);
  assert.equal(second.count('comments'), 0);
  assert.equal(second.loadState().updatedAt, next.updatedAt);
  second.setMeta('customFlag', '1');
  assert.equal(second.getMeta('customFlag'), '1');
  second.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SQLite store distinguishes an explicit null from an omitted field', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-null-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  const store = openStore(dbPath);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const state = sampleState();
  state.prs[0].comments[0].line = null;
  delete state.prs[0].comments[1].line;
  store.saveState(state);
  const comments = store.loadState().prs[0].comments;
  assert.equal(comments[0].line, null);
  assert.ok(Object.hasOwn(comments[0], 'line'));
  assert.ok(!Object.hasOwn(comments[1], 'line'));
  assert.ok(!Object.hasOwn(comments[1], 'suggestion'));
});

test('agent suggestions survive independently from analysis items and comments', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-suggestions-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  let store = openStore(dbPath);
  t.after(() => {
    try {
      store.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const state = sampleState();
  store.saveState(state);
  const next = structuredClone(state);
  next.prs[0].comments = [];
  next.prs[0].analysis.status = 'error';
  next.prs[0].analysis.items = [];
  next.prs[0].analysis.suggestions[0].resolved = true;
  next.prs[0].analysis.suggestions[0].reason = '保留完整依据\n第二行';
  store.saveState(next);

  assert.equal(store.count('comments'), 0);
  assert.equal(store.count('analysis_items'), 0);
  assert.equal(store.count('agent_suggestions'), 1);
  store.close();

  store = openStore(dbPath);
  const loaded = store.loadState().prs[0].analysis;
  assert.deepEqual(loaded.items, []);
  assert.deepEqual(loaded.suggestions, next.prs[0].analysis.suggestions);
  assert.equal(loaded.suggestions[0].resolved, true);
  assert.equal(loaded.suggestions[0].reason, '保留完整依据\n第二行');
});

test('opening a database recreates a missing table without backfilling existing analysis rows', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-missing-table-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  let store = openStore(dbPath);
  t.after(() => {
    try {
      store.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const state = sampleState();
  store.saveState(state);
  store.db.exec('DROP TABLE tracker_agent_suggestions;');
  store.close();

  store = openStore(dbPath);
  assert.equal(store.count('agent_suggestions'), 0);
  assert.equal(store.count('analysis_items'), 1);
  assert.deepEqual(store.loadState().prs[0].analysis.suggestions, []);
});

test('saveState writes only changed rows and deletes only vanished children', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-incremental-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  const store = openStore(dbPath);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const initial = sampleState();
  const second = structuredClone(initial.prs[0]);
  second.key = 'example/repo#262';
  second.number = 262;
  second.title = 'feat: untouched';
  initial.prs.push(second);
  store.saveState(initial);

  store.db.exec(`
    CREATE TABLE write_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, op TEXT NOT NULL);
    CREATE TRIGGER pr_ins AFTER INSERT ON tracker_prs BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_prs', 'INSERT'); END;
    CREATE TRIGGER pr_upd AFTER UPDATE ON tracker_prs BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_prs', 'UPDATE'); END;
    CREATE TRIGGER pr_del AFTER DELETE ON tracker_prs BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_prs', 'DELETE'); END;
    CREATE TRIGGER runs_del AFTER DELETE ON tracker_pipeline_runs BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_pipeline_runs', 'DELETE'); END;
    CREATE TRIGGER comments_del AFTER DELETE ON tracker_comments BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_comments', 'DELETE'); END;
    CREATE TRIGGER fix_upd AFTER UPDATE ON tracker_fixes BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_fixes', 'UPDATE'); END;
    CREATE TRIGGER analysis_upd AFTER UPDATE ON tracker_analysis BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_analysis', 'UPDATE'); END;
    CREATE TRIGGER notify_upd AFTER UPDATE ON tracker_notifications BEGIN INSERT INTO write_log(tbl, op) VALUES ('tracker_notifications', 'UPDATE'); END;
  `);

  const next = structuredClone(initial);
  next.prs[0].title = 'feat: renamed';
  next.prs[0].pipeline.runs = next.prs[0].pipeline.runs.slice(0, 1);
  next.prs[0].comments = next.prs[0].comments.slice(0, 1);
  store.saveState(next);

  const changes = store.db
    .prepare('SELECT tbl, op FROM write_log ORDER BY seq')
    .all()
    .map(({ tbl, op }) => `${tbl}:${op}`);
  assert.deepEqual(changes, ['tracker_prs:UPDATE', 'tracker_pipeline_runs:DELETE', 'tracker_comments:DELETE']);
  assert.equal(store.loadState().prs[0].title, 'feat: renamed');
  assert.equal(store.loadState().prs[1].title, 'feat: untouched');
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM tracker_pipeline_runs WHERE pr_key = ?').get(second.key).n, 2);
});

test('a failed normalized save rolls back parent and child changes together', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-rollback-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  const store = openStore(dbPath);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const before = sampleState();
  store.saveState(before);
  store.db.exec(`
    CREATE TRIGGER reject_bad_comment BEFORE INSERT ON tracker_comments
    WHEN NEW.body = 'reject this save'
    BEGIN SELECT RAISE(ABORT, 'rejected by test trigger'); END;
  `);

  const bad = structuredClone(before);
  bad.prs[0].title = 'must be rolled back';
  bad.prs[0].comments.push({ id: 'c3', body: 'reject this save', type: 'discussion', decision: 'pending', isNew: true });
  assert.throws(() => store.saveState(bad), /rejected by test trigger/);
  assert.deepEqual(store.loadState(), before);

  assert.throws(() => store.saveState({ prs: [{ title: 'no key' }], authError: '', updatedAt: '' }));
  assert.deepEqual(store.loadState(), before);
});

test('loadState reads every table from one WAL snapshot', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pr-store-snapshot-'));
  const dbPath = path.join(dir, 'pr-tracker.db');
  const reader = openStore(dbPath);
  const writer = openStore(dbPath);
  t.after(() => {
    reader.close();
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const before = sampleState();
  reader.saveState(before);
  const after = structuredClone(before);
  after.prs[0].title = 'written after the aggregate read started';
  after.prs[0].comments = [];
  after.prs[0].analysis.items = [];
  after.prs[0].fix.sessionId = 'session-after';
  after.prs[1] = {
    ...structuredClone(before.prs[0]),
    key: 'example/repo#262',
    number: 262,
    title: 'a PR that did not exist in the earlier snapshot'
  };
  after.updatedAt = '2026-12-17T11:00:00.000Z';

  // Commit a complete newer state while the first table of loadState has
  // already been read. Autocommit reads would stitch the before parent rows to
  // the after child rows and metadata; one read transaction must not.
  const prepare = reader.db.prepare.bind(reader.db);
  let switched = false;
  reader.db.prepare = sql => {
    const statement = prepare(sql);
    if (switched || sql !== 'SELECT * FROM tracker_prs ORDER BY position') return statement;
    return new Proxy(statement, {
      get(target, property) {
        if (property !== 'all') {
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return (...args) => {
          const rows = target.all(...args);
          if (!switched) {
            switched = true;
            writer.saveState(after);
          }
          return rows;
        };
      }
    });
  };

  let snapshot;
  try {
    snapshot = reader.loadState();
  } finally {
    reader.db.prepare = prepare;
  }
  assert.equal(switched, true);
  assert.deepEqual(snapshot, before);
  assert.deepEqual(writer.loadState(), after);
});
