import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stateSchema, type TrackerState } from './schema.js';

type Row = Record<string, unknown>;
type Db = DatabaseSync;

const TABLE = 'tracker_state';
const EMPTY_STATE: TrackerState = { prs: [], authError: '', updatedAt: '' };
const text = (value: unknown) => (value == null ? '' : String(value));
const parse = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};
const tableExists = (db: Db, name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

function initSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
  `);
}

function legacyState(db: Db): TrackerState {
  const group = (sql: string) => {
    const result = new Map<string, Row[]>();
    for (const row of db.prepare(sql).all() as Row[]) {
      const key = text(row.pr_key);
      result.set(key, [...(result.get(key) ?? []), row]);
    }
    return result;
  };
  const prs = db.prepare('SELECT * FROM prs ORDER BY updated_at IS NULL, updated_at, key').all() as Row[];
  const runs = group('SELECT * FROM pipeline_runs ORDER BY run_id');
  const comments = group('SELECT * FROM comments ORDER BY rowid');
  const analysisRows = new Map((db.prepare('SELECT * FROM pr_analysis').all() as Row[]).map(r => [text(r.pr_key), r]));
  const items = group('SELECT * FROM analysis_items ORDER BY rowid');
  const notifications = group('SELECT * FROM notifications');
  const meta = new Map((db.prepare('SELECT key, value FROM meta').all() as Row[]).map(r => [text(r.key), text(r.value)]));
  const objects = <T>(rows: Row[] | undefined): T[] => (rows ?? []).map(r => parse<T>(r.data_json, {} as T));
  return {
    authError: meta.get('authError') || '',
    updatedAt: meta.get('updatedAt') || '',
    prs: prs.map(row => {
      const key = text(row.key);
      const pr = parse<Row>(row.data_json, {});
      const analysisRow = analysisRows.get(key);
      const analysis = analysisRow
        ? parse<Row>(analysisRow.data_json, {})
        : {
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
            usedLatest: false
          };
      analysis.items = objects(items.get(key));
      analysis.worktreeDir = text(analysis.worktreeDir || analysisRow?.worktree_dir);
      analysis.sourceCommit = text(analysis.sourceCommit || analysisRow?.source_commit);
      analysis.usedLatest = Boolean(analysis.usedLatest || analysisRow?.used_latest);
      const notify: Record<string, Row> = { pipeline: {}, review: {} };
      for (const item of notifications.get(key) ?? []) {
        notify[text(item.kind)] = {
          fingerprint: text(item.fingerprint),
          sentAt: text(item.sent_at),
          messageId: text(item.message_id),
          chatId: text(item.chat_id),
          error: text(item.error),
          lastAttemptAt: text(item.last_attempt_at)
        };
      }
      return {
        ...pr,
        key,
        repo: text(pr.repo || row.repo),
        title: text(pr.title || row.title),
        state: text(pr.state || row.state),
        author: text(pr.author || row.author),
        url: text(pr.url || row.url),
        headSha: text(pr.headSha || row.head_sha),
        branch: text(pr.branch || row.branch),
        base: text(pr.base || row.base),
        workspaceDir: text(pr.workspaceDir || row.workspace_dir),
        headRepo: text(pr.headRepo || row.head_repo || pr.repo || row.repo),
        headRepoUrl: text(pr.headRepoUrl || row.head_repo_url),
        pipeline: { ...(pr.pipeline && typeof pr.pipeline === 'object' ? pr.pipeline : {}), runs: objects(runs.get(key)) },
        comments: objects(comments.get(key)),
        analysis,
        notify
      };
    })
  } as TrackerState;
}

function readRow(db: Db): { state: TrackerState; meta: Record<string, string>; updatedAt: string } | null {
  const row = db.prepare(`SELECT * FROM ${TABLE} WHERE id = 1`).get() as Row | undefined;
  if (!row) return null;
  const state = stateSchema.parse(parse<unknown>(row.data_json, null));
  const meta = parse<Record<string, string>>(row.meta_json, {});
  return { state, meta, updatedAt: text(row.updated_at) };
}

/** Open SQLite and migrate the old relational schema once, after taking a consistent SQLite backup. */
export function openStore(dbPath: string) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  initSchema(db);
  let current = readRow(db);
  if (!current && tableExists(db, 'prs')) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let backup = `${dbPath}.pre-json-${stamp}.bak`;
    for (let i = 1; fs.existsSync(backup); i += 1) backup = `${dbPath}.pre-json-${stamp}-${i}.bak`;
    db.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
    const state = stateSchema.parse(legacyState(db));
    const meta = Object.fromEntries((db.prepare('SELECT key, value FROM meta').all() as Row[]).map(row => [text(row.key), text(row.value)]));
    meta.storageVersion = '2';
    meta.stateMigratedAt = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`INSERT INTO ${TABLE}(id, version, data_json, meta_json, updated_at) VALUES (1, 2, ?, ?, ?)`).run(
        JSON.stringify(state),
        JSON.stringify(meta),
        state.updatedAt || new Date().toISOString()
      );
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* original error wins */
      }
      db.close();
      throw error;
    }
    current = readRow(db);
  }

  const loadState = (): TrackerState => structuredClone(readRow(db)?.state ?? EMPTY_STATE);
  const getMeta = (key: string): string | null => readRow(db)?.meta[key] ?? null;
  const setMeta = (key: string, value: unknown): void => {
    const row = readRow(db);
    const meta = { ...(row?.meta ?? {}), [key]: text(value) };
    db.prepare(
      `INSERT INTO ${TABLE}(id, version, data_json, meta_json, updated_at) VALUES (1, 2, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET meta_json=excluded.meta_json`
    ).run(JSON.stringify(EMPTY_STATE), JSON.stringify(meta), new Date().toISOString());
  };
  const saveState = (input: TrackerState): void => {
    const state = stateSchema.parse(input);
    const meta = readRow(db)?.meta ?? {};
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO ${TABLE}(id, version, data_json, meta_json, updated_at) VALUES (1, 2, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json, meta_json=excluded.meta_json, updated_at=excluded.updated_at`
    ).run(JSON.stringify(state), JSON.stringify(meta), now);
  };
  const count = (table: string): number => {
    const prs = loadState().prs as Array<Record<string, unknown>>;
    if (table === 'prs') return prs.length;
    if (!['pipeline_runs', 'comments', 'analysis_items', 'notifications'].includes(table)) return 0;
    return prs.reduce((total, pr) => {
      if (table === 'pipeline_runs') return total + ((pr.pipeline as { runs?: unknown[] } | undefined)?.runs?.length ?? 0);
      if (table === 'comments') return total + (Array.isArray(pr.comments) ? pr.comments.length : 0);
      if (table === 'analysis_items') return total + ((pr.analysis as { items?: unknown[] } | undefined)?.items?.length ?? 0);
      return total + Object.keys((pr.notify as object | undefined) ?? {}).length;
    }, 0);
  };
  return { db, dbPath, loadState, saveState, getMeta, setMeta, count, close: () => db.close() };
}

export type TrackerStore = ReturnType<typeof openStore>;
