import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stateSchema, type TrackerState } from './schema.js';
import { META_TABLE, NORMALIZED_SCHEMA_SQL, PR_SPEC } from './storage/schema.js';
import { countNormalizedRows, normalizedPrCount, readNormalizedState, writeNormalizedState } from './storage/database.js';

type Row = Record<string, unknown>;
type Db = DatabaseSync;
const STORAGE_VERSION = '3';
const LEGACY_VERSIONS = ['1', '2'];

const text = (value: unknown) => (value == null ? '' : String(value));
const tableExists = (db: Db, name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

function withTransaction<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the original error wins */
    }
    throw error;
  }
}

function readMeta(db: Db): Map<string, string> {
  if (!tableExists(db, META_TABLE)) return new Map();
  return new Map((db.prepare(`SELECT key, value FROM ${META_TABLE}`).all() as Row[]).map(row => [text(row.key), text(row.value)]));
}

function writeMeta(db: Db, key: string, value: string): void {
  db.prepare(
    `INSERT INTO ${META_TABLE}(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

/** Open SQLite with the current normalized schema. v1/v2 databases and JSON state files are not read or migrated. */
export function openStore(dbPath: string) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');

    const hasNormalized = tableExists(db, PR_SPEC.name);
    if (!hasNormalized) {
      const existingTables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Row[]).map(row => text(row.name));
      if (existingTables.length > 0) {
        throw new Error(`旧版数据库（v1/v2）不再受支持：${dbPath}。请备份后删除该数据库，再重新启动以创建新库。`);
      }
    } else {
      const version = readMeta(db).get('storageVersion');
      if (version && LEGACY_VERSIONS.includes(version)) {
        throw new Error(`旧版数据库（v${version}）不再受支持：${dbPath}。请备份后删除该数据库，再重新启动以创建新库。`);
      }
      if (version && version !== STORAGE_VERSION) {
        throw new Error(`不支持的数据库版本 v${version}：${dbPath}。当前仅支持 storageVersion=${STORAGE_VERSION}。`);
      }
    }

    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(NORMALIZED_SCHEMA_SQL);
    withTransaction(db, () => {
      if (readMeta(db).get('storageVersion') !== STORAGE_VERSION) writeMeta(db, 'storageVersion', STORAGE_VERSION);
    });

    const loadState = (): TrackerState => readNormalizedState(db);
    const getMeta = (key: string): string | null => {
      const row = db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = ?`).get(key) as Row | undefined;
      return row ? text(row.value) : null;
    };
    const setMeta = (key: string, value: unknown): void => {
      writeMeta(db, key, text(value));
    };
    const saveState = (input: TrackerState): void => {
      const state = stateSchema.parse(input);
      withTransaction(db, () => writeNormalizedState(db, state));
    };
    const count = (table: string): number => {
      if (table === 'prs') return normalizedPrCount(db);
      if (table === 'pipeline_runs' || table === 'comments' || table === 'analysis_items' || table === 'notifications') return countNormalizedRows(db, table);
      return 0;
    };
    return { db, dbPath, loadState, saveState, getMeta, setMeta, count, close: () => db.close() };
  } catch (error) {
    try {
      db.close();
    } catch {
      /* the original error wins */
    }
    throw error;
  }
}

export type TrackerStore = ReturnType<typeof openStore>;
