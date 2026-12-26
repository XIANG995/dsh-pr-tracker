import type { DatabaseSync } from 'node:sqlite';
import { stateSchema, type TrackerState } from '../schema.js';
import {
  AGENT_SUGGESTION_SPEC,
  ANALYSIS_ITEM_SPEC,
  ANALYSIS_SPEC,
  COMMENT_SPEC,
  FIX_SPEC,
  NOTIFICATION_SPEC,
  PIPELINE_SPEC,
  PR_SPEC,
  RUN_SPEC,
  asEntity,
  columnsOf,
  extraSet,
  makeRow,
  restoreRow,
  type Entity,
  type TableSpec
} from './schema.js';

type Row = Record<string, unknown>;

const PR_KNOWN = new Set([...Object.keys(PR_SPEC.fields), 'pipeline', 'comments', 'analysis', 'notify', 'fix']);
const PIPELINE_KNOWN = new Set([...extraSet(PIPELINE_SPEC), 'runs']);
const ANALYSIS_KNOWN = new Set([...extraSet(ANALYSIS_SPEC), 'items', 'suggestions']);
const FIX_KNOWN = extraSet(FIX_SPEC);
const RUN_KNOWN = extraSet(RUN_SPEC);
const COMMENT_KNOWN = extraSet(COMMENT_SPEC);
const ITEM_KNOWN = extraSet(ANALYSIS_ITEM_SPEC);
const SUGGESTION_KNOWN = extraSet(AGENT_SUGGESTION_SPEC);
const NOTIFY_KNOWN = extraSet(NOTIFICATION_SPEC);

function objectRows(source: unknown): Entity[] {
  if (!Array.isArray(source)) return [];
  return source.map(item => asEntity(item) ?? {});
}

function tableName(table: string): string {
  switch (table) {
    case 'prs':
      return PR_SPEC.name;
    case 'pipeline_runs':
      return RUN_SPEC.name;
    case 'comments':
      return COMMENT_SPEC.name;
    case 'analysis_items':
      return ANALYSIS_ITEM_SPEC.name;
    case 'agent_suggestions':
      return AGENT_SUGGESTION_SPEC.name;
    case 'notifications':
      return NOTIFICATION_SPEC.name;
    default:
      return '';
  }
}

interface NormalizedRows {
  prs: Entity[];
  fixes: Entity[];
  pipelines: Entity[];
  runs: Entity[];
  comments: Entity[];
  analysis: Entity[];
  items: Entity[];
  suggestions: Entity[];
  notifications: Entity[];
}

/** Turn one validated aggregate snapshot into relational rows; this never serializes the aggregate. */
function buildRows(state: TrackerState): NormalizedRows {
  const rows: NormalizedRows = { prs: [], fixes: [], pipelines: [], runs: [], comments: [], analysis: [], items: [], suggestions: [], notifications: [] };
  state.prs.forEach((input, position) => {
    const pr = asEntity(input) ?? {};
    const key = String(pr.key);
    const prRow = makeRow(pr, PR_SPEC, PR_KNOWN);
    prRow.key = key;
    prRow.position = position;
    prRow.hasPipelineRuns = Array.isArray(asEntity(pr.pipeline)?.runs) ? 1 : 0;
    prRow.hasComments = Array.isArray(pr.comments) ? 1 : 0;
    prRow.hasAnalysisItems = Array.isArray(asEntity(pr.analysis)?.items) ? 1 : 0;
    prRow.hasNotify = asEntity(pr.notify) !== null ? 1 : 0;
    rows.prs.push(prRow);

    const fix = asEntity(pr.fix);
    if (fix) {
      const row = makeRow(fix, FIX_SPEC, FIX_KNOWN);
      row.pr_key = key;
      rows.fixes.push(row);
    }

    const pipeline = asEntity(pr.pipeline);
    if (pipeline) {
      const row = makeRow(pipeline, PIPELINE_SPEC, PIPELINE_KNOWN);
      row.pr_key = key;
      rows.pipelines.push(row);
    }

    objectRows(pipeline?.runs).forEach((run, ordinal) => {
      const row = makeRow(run, RUN_SPEC, RUN_KNOWN);
      row.pr_key = key;
      row.ordinal = ordinal;
      rows.runs.push(row);
    });

    objectRows(pr.comments).forEach((comment, ordinal) => {
      const row = makeRow(comment, COMMENT_SPEC, COMMENT_KNOWN);
      row.pr_key = key;
      row.ordinal = ordinal;
      rows.comments.push(row);
    });

    const analysis = asEntity(pr.analysis);
    if (analysis) {
      const row = makeRow(analysis, ANALYSIS_SPEC, ANALYSIS_KNOWN);
      row.pr_key = key;
      rows.analysis.push(row);
    }

    objectRows(analysis?.items).forEach((item, ordinal) => {
      const row = makeRow(item, ANALYSIS_ITEM_SPEC, ITEM_KNOWN);
      row.pr_key = key;
      row.ordinal = ordinal;
      rows.items.push(row);
    });

    objectRows(analysis?.suggestions).forEach(suggestion => {
      const row = makeRow(suggestion, AGENT_SUGGESTION_SPEC, SUGGESTION_KNOWN);
      row.pr_key = key;
      // A comment id is the durable business key; empty ids cannot identify a suggestion.
      if (row.commentId === null || row.commentId === '') return;
      rows.suggestions.push(row);
    });

    const notify = asEntity(pr.notify);
    if (notify) {
      Object.entries(notify).forEach(([kind, value], ordinal) => {
        const part = asEntity(value) ?? {};
        const row = makeRow(part, NOTIFICATION_SPEC, NOTIFY_KNOWN);
        row.pr_key = key;
        row.kind = kind;
        row.ordinal = ordinal;
        rows.notifications.push(row);
      });
    }
  });
  return rows;
}

function rowKey(row: Row, columns: readonly string[]): string {
  return JSON.stringify(
    columns.map(column => {
      const value = row[column];
      return [value === null || value === undefined ? 'null' : typeof value, value];
    })
  );
}

function sameRow(left: Row, right: Row, columns: readonly string[]): boolean {
  return columns.every(column => {
    const a = left[column] ?? null;
    const b = right[column] ?? null;
    return a === b;
  });
}

/**
 * Write only rows whose content changed, and delete only rows that disappeared.
 * Must be called inside a transaction. `saveState` is the only caller.
 */
function syncTable(db: DatabaseSync, spec: TableSpec, desiredRows: Entity[]): void {
  const columns = columnsOf(spec);
  const existing = db.prepare(`SELECT * FROM ${spec.name}`).all() as Row[];
  const existingByKey = new Map(existing.map(row => [rowKey(row, spec.primaryKey), row]));
  const desiredByKey = new Map<string, Entity>();
  for (const row of desiredRows) {
    for (const column of spec.primaryKey) if (row[column] === null || row[column] === undefined) throw new TypeError(`${spec.name}.${column} is required`);
    desiredByKey.set(rowKey(row, spec.primaryKey), row);
  }

  const updateColumns = columns.filter(column => !spec.primaryKey.includes(column));
  const upsert = db.prepare(
    `INSERT INTO ${spec.name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
     ON CONFLICT(${spec.primaryKey.join(', ')}) DO UPDATE SET ${updateColumns.map(column => `${column} = excluded.${column}`).join(', ')}`
  );
  for (const [key, row] of desiredByKey) {
    const old = existingByKey.get(key);
    if (old && sameRow(old, row, columns)) continue;
    upsert.run(...columns.map(column => (row[column] ?? null) as never));
  }

  const removeKey = spec.primaryKey.map(column => `${column} = ?`).join(' AND ');
  const remove = db.prepare(`DELETE FROM ${spec.name} WHERE ${removeKey}`);
  for (const [key, row] of existingByKey) {
    if (!desiredByKey.has(key)) remove.run(...spec.primaryKey.map(column => (row[column] ?? null) as never));
  }
}

function syncMetaValue(db: DatabaseSync, key: string, value: string): void {
  const current = db.prepare('SELECT value FROM tracker_meta WHERE key = ?').get(key) as Row | undefined;
  if (current && String(current.value) === value) return;
  db.prepare(
    `INSERT INTO tracker_meta(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

/** Reconcile a snapshot into normalized rows. Must be called inside a transaction. */
export function writeNormalizedState(db: DatabaseSync, state: TrackerState): void {
  const rows = buildRows(state);
  // Parents first: deleting a PR cascades its old child rows before those tables are reconciled.
  syncTable(db, PR_SPEC, rows.prs);
  syncTable(db, FIX_SPEC, rows.fixes);
  syncTable(db, PIPELINE_SPEC, rows.pipelines);
  syncTable(db, RUN_SPEC, rows.runs);
  syncTable(db, COMMENT_SPEC, rows.comments);
  syncTable(db, ANALYSIS_SPEC, rows.analysis);
  syncTable(db, ANALYSIS_ITEM_SPEC, rows.items);
  syncTable(db, AGENT_SUGGESTION_SPEC, rows.suggestions);
  syncTable(db, NOTIFICATION_SPEC, rows.notifications);
  syncMetaValue(db, 'authError', String(state.authError ?? ''));
  syncMetaValue(db, 'updatedAt', String(state.updatedAt ?? ''));
}

function groupByPr(db: DatabaseSync, table: string, order: string): Map<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all() as Row[]) {
    const key = String(row.pr_key);
    const list = grouped.get(key);
    if (list) list.push(row);
    else grouped.set(key, [row]);
  }
  return grouped;
}

/** Reassemble the runtime's public aggregate shape from normalized rows. */
export function readNormalizedState(db: DatabaseSync): TrackerState {
  // All SELECTs must observe the same WAL snapshot. In autocommit mode each
  // statement gets its own read transaction, so a concurrent save could make
  // the reconstructed aggregate mix two states.
  db.exec('BEGIN');
  try {
    const prRows = db.prepare('SELECT * FROM tracker_prs ORDER BY position').all() as Row[];
    const fixes = new Map((db.prepare('SELECT * FROM tracker_fixes').all() as Row[]).map(row => [String(row.pr_key), row]));
    const pipelines = new Map((db.prepare('SELECT * FROM tracker_pipelines').all() as Row[]).map(row => [String(row.pr_key), row]));
    const analyses = new Map((db.prepare('SELECT * FROM tracker_analysis').all() as Row[]).map(row => [String(row.pr_key), row]));
    const runs = groupByPr(db, RUN_SPEC.name, 'pr_key, ordinal');
    const comments = groupByPr(db, COMMENT_SPEC.name, 'pr_key, ordinal');
    const items = groupByPr(db, ANALYSIS_ITEM_SPEC.name, 'pr_key, ordinal');
    const suggestions = groupByPr(db, AGENT_SUGGESTION_SPEC.name, 'pr_key, commentId');
    const notifications = groupByPr(db, NOTIFICATION_SPEC.name, 'pr_key, ordinal');

    const prs = prRows.map(row => {
      const key = String(row.key);
      const pr = restoreRow(row, PR_SPEC);

      const fix = fixes.get(key);
      if (fix) pr.fix = restoreRow(fix, FIX_SPEC);

      const pipeline = pipelines.get(key);
      if (pipeline) {
        pr.pipeline = restoreRow(pipeline, PIPELINE_SPEC);
        if (row.hasPipelineRuns) (pr.pipeline as Entity).runs = (runs.get(key) ?? []).map(run => restoreRow(run, RUN_SPEC));
      }
      if (row.hasComments) pr.comments = (comments.get(key) ?? []).map(comment => restoreRow(comment, COMMENT_SPEC));

      const analysis = analyses.get(key);
      if (analysis) {
        pr.analysis = restoreRow(analysis, ANALYSIS_SPEC);
        if (row.hasAnalysisItems) (pr.analysis as Entity).items = (items.get(key) ?? []).map(item => restoreRow(item, ANALYSIS_ITEM_SPEC));
        (pr.analysis as Entity).suggestions = (suggestions.get(key) ?? []).map(suggestion => restoreRow(suggestion, AGENT_SUGGESTION_SPEC));
      }

      if (row.hasNotify) {
        const notify: Entity = {};
        for (const notification of notifications.get(key) ?? []) notify[String(notification.kind)] = restoreRow(notification, NOTIFICATION_SPEC);
        pr.notify = notify;
      }
      return pr;
    });

    const meta = new Map((db.prepare('SELECT key, value FROM tracker_meta').all() as Row[]).map(row => [String(row.key), String(row.value)]));
    const state = stateSchema.parse({ prs, authError: meta.get('authError') ?? '', updatedAt: meta.get('updatedAt') ?? '' });
    db.exec('COMMIT');
    return state;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the original error wins */
    }
    throw error;
  }
}

export function countNormalizedRows(db: DatabaseSync, table: string): number {
  const name = tableName(table);
  if (!name) return 0;
  const row = db.prepare(`SELECT count(*) AS n FROM ${name}`).get() as Row | undefined;
  return Number(row?.n ?? 0);
}

export function normalizedPrCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT count(*) AS n FROM tracker_prs').get() as Row | undefined;
  return Number(row?.n ?? 0);
}
