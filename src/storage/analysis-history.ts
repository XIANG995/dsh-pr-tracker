import type { DatabaseSync } from 'node:sqlite';

export type AnalysisRunTrigger = 'auto' | 'manual';
export type AnalysisRunStatus = 'running' | 'done' | 'failed' | 'skipped' | 'cancelled';
export type AnalysisRunItem = {
  commentId: string;
  verdict: string;
  reason: string;
  suggestion: string;
};
export type AnalysisRunStart = {
  runId: string;
  prKey: string;
  trigger: AnalysisRunTrigger;
  startedAt: string;
  fingerprint: string;
  headSha: string;
  comments: unknown[];
};
export type AnalysisRunChange = {
  runId: string;
  fingerprint?: string;
  headSha?: string;
  sourceCommit?: string;
  sessionId?: string;
  model?: string;
  summary?: string;
  error?: string;
};
export type AnalysisRunFinish = {
  runId: string;
  status: Exclude<AnalysisRunStatus, 'running'>;
  finishedAt: string;
  fingerprint?: string;
  headSha?: string;
  sourceCommit?: string;
  sessionId?: string;
  model?: string;
  summary?: string;
  error?: string;
  items?: AnalysisRunItem[];
};
export type AnalysisRunTransaction = {
  start?: AnalysisRunStart;
  change?: AnalysisRunChange;
  finish?: AnalysisRunFinish;
};

const text = (value: unknown): string => (value == null ? '' : String(value));

function startAnalysisRun(db: DatabaseSync, run: AnalysisRunStart): void {
  db.prepare(
    `INSERT INTO tracker_analysis_runs
      (run_id, pr_key, trigger, status, started_at, fingerprint, head_sha, comments_json)
     VALUES (?, ?, ?, 'running', ?, ?, ?, ?)`
  ).run(run.runId, run.prKey, run.trigger, run.startedAt, run.fingerprint, run.headSha, JSON.stringify(run.comments));
}

function changeAnalysisRun(db: DatabaseSync, change: AnalysisRunChange): void {
  const fields: Array<[string, string | undefined]> = [
    ['fingerprint', change.fingerprint],
    ['head_sha', change.headSha],
    ['source_commit', change.sourceCommit],
    ['session_id', change.sessionId],
    ['model', change.model],
    ['summary', change.summary],
    ['error', change.error]
  ];
  const present = fields.filter(([, value]) => value !== undefined);
  if (present.length === 0) return;
  db.prepare(`UPDATE tracker_analysis_runs SET ${present.map(([name]) => `${name} = ?`).join(', ')} WHERE run_id = ?`).run(
    ...present.map(([, value]) => value ?? ''),
    change.runId
  );
}

function finishAnalysisRun(db: DatabaseSync, finish: AnalysisRunFinish): void {
  const existing = db.prepare('SELECT 1 AS present FROM tracker_analysis_runs WHERE run_id = ?').get(finish.runId);
  if (!existing) return;
  const fields: Array<[string, string | undefined]> = [
    ['status', finish.status],
    ['finished_at', finish.finishedAt],
    ['fingerprint', finish.fingerprint],
    ['head_sha', finish.headSha],
    ['source_commit', finish.sourceCommit],
    ['session_id', finish.sessionId],
    ['model', finish.model],
    ['summary', finish.summary],
    ['error', finish.error]
  ];
  const present = fields.filter(([name, value]) => name === 'status' || value !== undefined);
  db.prepare(`UPDATE tracker_analysis_runs SET ${present.map(([name]) => `${name} = ?`).join(', ')} WHERE run_id = ?`).run(
    ...present.map(([, value]) => value ?? ''),
    finish.runId
  );
  if (finish.items !== undefined) {
    db.prepare('DELETE FROM tracker_analysis_run_items WHERE run_id = ?').run(finish.runId);
    const insert = db.prepare(
      `INSERT INTO tracker_analysis_run_items (run_id, ordinal, comment_id, verdict, reason, suggestion)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    finish.items.forEach((item, index) => {
      insert.run(finish.runId, index, text(item.commentId), text(item.verdict), text(item.reason), text(item.suggestion));
    });
  }
}

export function applyAnalysisRunTransaction(db: DatabaseSync, transaction: AnalysisRunTransaction): void {
  if (transaction.start) startAnalysisRun(db, transaction.start);
  if (transaction.change) changeAnalysisRun(db, transaction.change);
  if (transaction.finish) finishAnalysisRun(db, transaction.finish);
}

export function cancelRunningAnalysisRuns(db: DatabaseSync, finishedAt: string, error: string): number {
  const result = db
    .prepare(`UPDATE tracker_analysis_runs SET status = 'cancelled', finished_at = ?, error = ? WHERE status = 'running'`)
    .run(finishedAt, error);
  return Number(result.changes || 0);
}

export function countAnalysisRunRows(db: DatabaseSync, table: string): number {
  const name =
    table === 'analysis_runs' ? 'tracker_analysis_runs' : table === 'analysis_run_items' ? 'tracker_analysis_run_items' : '';
  if (!name) return 0;
  const row = db.prepare(`SELECT COUNT(*) AS total FROM ${name}`).get() as Record<string, unknown> | undefined;
  return Number(row?.total || 0);
}
