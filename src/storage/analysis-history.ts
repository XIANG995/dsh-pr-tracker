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
export type AnalysisRunFinish = AnalysisRunChange & {
  status: Exclude<AnalysisRunStatus, 'running'>;
  finishedAt: string;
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

type RunField = [string, string | undefined];

function changeFields(change: AnalysisRunChange): RunField[] {
  return [
    ['fingerprint', change.fingerprint],
    ['head_sha', change.headSha],
    ['source_commit', change.sourceCommit],
    ['session_id', change.sessionId],
    ['model', change.model],
    ['summary', change.summary],
    ['error', change.error]
  ];
}

function updateAnalysisRun(db: DatabaseSync, runId: string, fields: RunField[], required = ''): void {
  const present = fields.filter(([name, value]) => name === required || value !== undefined);
  if (present.length === 0) return;
  db.prepare(`UPDATE tracker_analysis_runs SET ${present.map(([name]) => `${name} = ?`).join(', ')} WHERE run_id = ?`).run(
    ...present.map(([, value]) => value ?? ''),
    runId
  );
}

function finishAnalysisRun(db: DatabaseSync, finish: AnalysisRunFinish): void {
  const existing = db.prepare('SELECT 1 AS present FROM tracker_analysis_runs WHERE run_id = ?').get(finish.runId);
  if (!existing) return;
  updateAnalysisRun(db, finish.runId, [
    ['status', finish.status],
    ['finished_at', finish.finishedAt],
    ...changeFields(finish)
  ], 'status');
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
  if (transaction.change) updateAnalysisRun(db, transaction.change.runId, changeFields(transaction.change));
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
