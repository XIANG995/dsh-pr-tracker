import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stateSchema, type TrackerState } from './schema.js';
import { META_TABLE, NORMALIZED_SCHEMA_SQL } from './storage/schema.js';
import { countNormalizedRows, normalizedPrCount, readNormalizedState, writeNormalizedState } from './storage/database.js';
import {
  applyAnalysisRunTransaction,
  cancelRunningAnalysisRuns,
  countAnalysisRunRows,
  type AnalysisRunTransaction
} from './storage/analysis-history.js';

type Row = Record<string, unknown>;
type Db = DatabaseSync;

const text = (value: unknown) => (value == null ? '' : String(value));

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

/** Open SQLite using the current normalized tables, creating any that do not exist. */
export function openStore(dbPath: string) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(NORMALIZED_SCHEMA_SQL);
    cancelRunningAnalysisRuns(db, new Date().toISOString(), '服务重启导致分析中断');

    const loadState = (): TrackerState => readNormalizedState(db);
    const getMeta = (key: string): string | null => {
      const row = db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = ?`).get(key) as Row | undefined;
      return row ? text(row.value) : null;
    };
    const setMeta = (key: string, value: unknown): void => {
      db.prepare(
        `INSERT INTO ${META_TABLE}(key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(key, text(value));
    };
    const saveState = (input: TrackerState, analysisRun?: AnalysisRunTransaction): void => {
      const state = stateSchema.parse(input);
      withTransaction(db, () => {
        writeNormalizedState(db, state);
        if (analysisRun) applyAnalysisRunTransaction(db, analysisRun);
      });
    };
    const count = (table: string): number => {
      if (table === 'prs') return normalizedPrCount(db);
      if (table === 'pipeline_runs' || table === 'comments' || table === 'analysis_items' || table === 'agent_suggestions' || table === 'notifications') return countNormalizedRows(db, table);
      if (table === 'analysis_runs' || table === 'analysis_run_items') return countAnalysisRunRows(db, table);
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
