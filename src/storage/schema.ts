/**
 * Relational storage.
 *
 * Every PR and its pipeline runs, comments, analysis and notification records
 * have their own SQLite rows. Columns used by the tracker are typed and
 * queryable. `extra_json` holds only additive, unknown fields from a single
 * entity (never the complete tracker state) so unknown plugin payload fields
 * survive a save/load round trip. `null_fields_json` is a small presence marker:
 * SQLite stores both an absent field and an explicit null as NULL, so it lists
 * the columns that were explicitly null and must be restored as `null`.
 *
 * Durable agent suggestions are keyed by PR and review comment. They are
 * separate from `tracker_analysis_items`, which is only the latest analysis
 * snapshot and may be cleared when a new analysis starts.
 */

export type ColumnKind = 'text' | 'bool' | 'any' | 'json';
export type Entity = Record<string, unknown>;
export type SqlValue = null | number | string | bigint | Uint8Array;

export interface TableSpec {
  name: string;
  primaryKey: readonly string[];
  fields: Readonly<Record<string, ColumnKind>>;
  auxiliaries?: Readonly<Record<string, ColumnKind>>;
  extras?: boolean;
}

export const META_TABLE = 'tracker_meta';

export const PR_SPEC: TableSpec = {
  name: 'tracker_prs',
  primaryKey: ['key'],
  fields: {
    key: 'text',
    repo: 'text',
    owner: 'text',
    repoName: 'text',
    number: 'any',
    url: 'text',
    title: 'text',
    branch: 'text',
    base: 'text',
    state: 'text',
    author: 'text',
    headSha: 'text',
    headRepo: 'text',
    headRepoUrl: 'text',
    headOwner: 'text',
    cwd: 'text',
    repoPath: 'text',
    workspaceDir: 'text',
    createdAt: 'text',
    recordedAt: 'text',
    lastRefreshedAt: 'text',
    error: 'text',
    pipelineHint: 'text',
    commentsPulledAt: 'text',
    commentsError: 'text',
    cleanupWarning: 'text',
    worktreesCleanedAt: 'text',
    platformMergeable: 'bool'
  },
  auxiliaries: {
    position: 'any',
    hasPipelineRuns: 'bool',
    hasComments: 'bool',
    hasAnalysisItems: 'bool',
    hasNotify: 'bool'
  },
  extras: true
};

export const FIX_SPEC: TableSpec = {
  name: 'tracker_fixes',
  primaryKey: ['pr_key'],
  fields: {
    worktreeDir: 'text',
    branch: 'text',
    sourceBranch: 'text',
    sourceRepo: 'text',
    remote: 'text',
    baseCommit: 'text',
    branchBase: 'text',
    sessionId: 'text',
    startedAt: 'text',
    installMode: 'text',
    installCommand: 'text',
    installError: 'text',
    stale: 'bool',
    dirty: 'bool',
    reusedWorktree: 'bool',
    usedLatest: 'bool'
  },
  extras: true
};

export const PIPELINE_SPEC: TableSpec = {
  name: 'tracker_pipelines',
  primaryKey: ['pr_key'],
  fields: {
    status: 'text',
    updatedAt: 'text',
    error: 'text'
  },
  extras: true
};

export const RUN_SPEC: TableSpec = {
  name: 'tracker_pipeline_runs',
  primaryKey: ['pr_key', 'ordinal'],
  fields: {
    id: 'any',
    runNumber: 'any',
    name: 'text',
    status: 'text',
    rawStatus: 'text',
    url: 'text',
    createdAt: 'text',
    updatedAt: 'text',
    event: 'text',
    branch: 'text',
    headSha: 'text'
  },
  extras: true
};

export const COMMENT_SPEC: TableSpec = {
  name: 'tracker_comments',
  primaryKey: ['pr_key', 'ordinal'],
  fields: {
    id: 'any',
    author: 'text',
    body: 'text',
    path: 'text',
    line: 'any',
    createdAt: 'text',
    url: 'text',
    type: 'text',
    resolved: 'bool',
    severity: 'text',
    suggestion: 'text',
    isAi: 'bool',
    isReview: 'bool',
    decision: 'text',
    manualDecision: 'bool',
    isNew: 'bool',
    fileUrl: 'text',
    diffPosition: 'json',
    discussionOnly: 'bool'
  },
  extras: true
};

export const ANALYSIS_SPEC: TableSpec = {
  name: 'tracker_analysis',
  primaryKey: ['pr_key'],
  fields: {
    status: 'text',
    fingerprint: 'text',
    summary: 'text',
    sessionId: 'text',
    startedAt: 'text',
    finishedAt: 'text',
    error: 'text',
    worktreeDir: 'text',
    sourceCommit: 'text',
    usedLatest: 'bool',
    stale: 'bool',
    autoAnalyzed: 'bool'
  },
  extras: true
};

export const ANALYSIS_ITEM_SPEC: TableSpec = {
  name: 'tracker_analysis_items',
  primaryKey: ['pr_key', 'ordinal'],
  fields: {
    commentId: 'any',
    verdict: 'text',
    reason: 'text',
    suggestion: 'text'
  },
  extras: true
};

export const AGENT_SUGGESTION_SPEC: TableSpec = {
  name: 'tracker_agent_suggestions',
  primaryKey: ['pr_key', 'commentId'],
  fields: {
    commentId: 'text',
    verdict: 'text',
    reason: 'text',
    suggestion: 'text',
    resolved: 'bool',
    updatedAt: 'text'
  },
  extras: true
};

export const NOTIFICATION_SPEC: TableSpec = {
  name: 'tracker_notifications',
  primaryKey: ['pr_key', 'kind'],
  fields: {
    fingerprint: 'text',
    sentAt: 'text',
    messageId: 'text',
    chatId: 'text',
    error: 'text',
    lastAttemptAt: 'text'
  },
  auxiliaries: { ordinal: 'any' },
  extras: true
};

export const CHILD_SPECS = {
  fix: FIX_SPEC,
  pipeline: PIPELINE_SPEC,
  runs: RUN_SPEC,
  comments: COMMENT_SPEC,
  analysis: ANALYSIS_SPEC,
  items: ANALYSIS_ITEM_SPEC,
  suggestions: AGENT_SUGGESTION_SPEC,
  notifications: NOTIFICATION_SPEC
} as const;

export const NORMALIZED_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${META_TABLE} (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tracker_prs (
    key TEXT PRIMARY KEY,
    repo TEXT, owner TEXT, repoName TEXT, number, url TEXT, title TEXT,
    branch TEXT, base TEXT, state TEXT, author TEXT, headSha TEXT,
    headRepo TEXT, headRepoUrl TEXT, headOwner TEXT, cwd TEXT, repoPath TEXT,
    workspaceDir TEXT, createdAt TEXT, recordedAt TEXT, lastRefreshedAt TEXT,
    error TEXT, pipelineHint TEXT, commentsPulledAt TEXT, commentsError TEXT,
    cleanupWarning TEXT, worktreesCleanedAt TEXT, platformMergeable INTEGER,
    position INTEGER NOT NULL,
    hasPipelineRuns INTEGER NOT NULL DEFAULT 0,
    hasComments INTEGER NOT NULL DEFAULT 0,
    hasAnalysisItems INTEGER NOT NULL DEFAULT 0,
    hasNotify INTEGER NOT NULL DEFAULT 0,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS tracker_fixes (
    pr_key TEXT PRIMARY KEY REFERENCES tracker_prs(key) ON DELETE CASCADE,
    worktreeDir TEXT, branch TEXT, sourceBranch TEXT, sourceRepo TEXT,
    remote TEXT, baseCommit TEXT, branchBase TEXT, sessionId TEXT,
    startedAt TEXT, installMode TEXT, installCommand TEXT, installError TEXT,
    stale INTEGER, dirty INTEGER, reusedWorktree INTEGER, usedLatest INTEGER,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS tracker_pipelines (
    pr_key TEXT PRIMARY KEY REFERENCES tracker_prs(key) ON DELETE CASCADE,
    status TEXT, updatedAt TEXT, error TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS tracker_pipeline_runs (
    pr_key TEXT NOT NULL REFERENCES tracker_prs(key) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    id, runNumber, name TEXT, status TEXT, rawStatus TEXT, url TEXT,
    createdAt TEXT, updatedAt TEXT, event TEXT, branch TEXT, headSha TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (pr_key, ordinal)
  );

  CREATE TABLE IF NOT EXISTS tracker_comments (
    pr_key TEXT NOT NULL REFERENCES tracker_prs(key) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    id, author TEXT, body TEXT, path TEXT, line, createdAt TEXT, url TEXT,
    type TEXT, resolved INTEGER, severity TEXT, suggestion TEXT,
    isAi INTEGER, isReview INTEGER, decision TEXT, manualDecision INTEGER,
    isNew INTEGER, fileUrl TEXT, diffPosition TEXT, discussionOnly INTEGER,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (pr_key, ordinal)
  );

  CREATE TABLE IF NOT EXISTS tracker_analysis (
    pr_key TEXT PRIMARY KEY REFERENCES tracker_prs(key) ON DELETE CASCADE,
    status TEXT, fingerprint TEXT, summary TEXT, sessionId TEXT,
    startedAt TEXT, finishedAt TEXT, error TEXT, worktreeDir TEXT,
    sourceCommit TEXT, usedLatest INTEGER, stale INTEGER,
    autoAnalyzed INTEGER, extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS tracker_analysis_items (
    pr_key TEXT NOT NULL REFERENCES tracker_prs(key) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    commentId, verdict TEXT, reason TEXT, suggestion TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (pr_key, ordinal)
  );

  CREATE TABLE IF NOT EXISTS tracker_analysis_runs (
    run_id TEXT PRIMARY KEY,
    pr_key TEXT NOT NULL REFERENCES tracker_prs(key) ON DELETE CASCADE,
    trigger TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT '',
    fingerprint TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL DEFAULT '',
    source_commit TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    comments_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS tracker_analysis_run_items (
    run_id TEXT NOT NULL REFERENCES tracker_analysis_runs(run_id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    comment_id TEXT NOT NULL,
    verdict TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    suggestion TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (run_id, ordinal)
  );

  CREATE TABLE IF NOT EXISTS tracker_agent_suggestions (
    pr_key TEXT NOT NULL REFERENCES tracker_prs(key) ON DELETE CASCADE,
    commentId TEXT NOT NULL,
    verdict TEXT, reason TEXT, suggestion TEXT, resolved INTEGER, updatedAt TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (pr_key, commentId)
  );

  CREATE TABLE IF NOT EXISTS tracker_notifications (
    pr_key TEXT NOT NULL REFERENCES tracker_prs(key) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    fingerprint TEXT, sentAt TEXT, messageId TEXT, chatId TEXT, error TEXT,
    lastAttemptAt TEXT,
    extra_json TEXT NOT NULL DEFAULT '{}',
    null_fields_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (pr_key, kind)
  );

  CREATE INDEX IF NOT EXISTS idx_tracker_prs_branch ON tracker_prs(repo, branch);
  CREATE INDEX IF NOT EXISTS idx_tracker_prs_state ON tracker_prs(state);
  CREATE INDEX IF NOT EXISTS idx_tracker_runs_identity ON tracker_pipeline_runs(pr_key, id);
  CREATE INDEX IF NOT EXISTS idx_tracker_analysis_runs_pr ON tracker_analysis_runs(pr_key, started_at);
  CREATE INDEX IF NOT EXISTS idx_tracker_comments_decision ON tracker_comments(pr_key, decision);
  CREATE INDEX IF NOT EXISTS idx_tracker_comments_id ON tracker_comments(pr_key, id);
  CREATE INDEX IF NOT EXISTS idx_tracker_agent_suggestions_resolved ON tracker_agent_suggestions(pr_key, resolved);
  CREATE INDEX IF NOT EXISTS idx_tracker_notifications_kind ON tracker_notifications(kind);
`;

export function columnsOf(spec: TableSpec): string[] {
  return [...new Set([...spec.primaryKey, ...Object.keys(spec.fields), ...Object.keys(spec.auxiliaries ?? {}), ...(spec.extras ? ['extra_json'] : []), 'null_fields_json'])];
}

const isAbsent = (value: unknown): boolean => value === undefined || value === null;

function encode(value: unknown, kind: ColumnKind): SqlValue {
  if (isAbsent(value)) return null;
  if (kind === 'bool') return value ? 1 : 0;
  if (kind === 'json') return JSON.stringify(value);
  if (kind === 'text') return String(value);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  throw new TypeError(`SQLite scalar column cannot store ${typeof value}`);
}

function decode(value: unknown, kind: ColumnKind): unknown {
  if (kind === 'bool') return Boolean(value);
  if (kind === 'json') {
    if (typeof value !== 'string') throw new TypeError('Structured column must contain JSON text');
    return JSON.parse(value);
  }
  return value;
}

/** Convert one persisted entity to explicit SQLite columns. */
export function makeRow(source: Entity, spec: TableSpec, known: ReadonlySet<string>): Entity {
  const row: Entity = {};
  const nullFields: string[] = [];
  for (const [name, kind] of Object.entries(spec.fields)) {
    const value = source[name];
    if (value === null) nullFields.push(name);
    row[name] = encode(value, kind);
  }
  for (const [name, kind] of Object.entries(spec.auxiliaries ?? {})) {
    if (name in source) {
      if (source[name] === null) nullFields.push(name);
      row[name] = encode(source[name], kind);
    }
  }
  if (spec.extras) {
    const extra: Entity = {};
    for (const [name, value] of Object.entries(source)) if (!known.has(name) && value !== undefined) extra[name] = value;
    row.extra_json = JSON.stringify(extra);
  }
  row.null_fields_json = JSON.stringify(nullFields);
  return row;
}

/** Rebuild one entity, including only columns that were present. */
export function restoreRow(row: Entity, spec: TableSpec, overrides: Entity = {}): Entity {
  const result: Entity = {};
  const explicitNulls = new Set<string>();
  const marker = row.null_fields_json;
  if (marker !== null && marker !== undefined) {
    if (typeof marker !== 'string') throw new TypeError(`${spec.name}.null_fields_json must contain JSON text`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(marker);
    } catch {
      throw new Error(`${spec.name}.null_fields_json contains invalid JSON`);
    }
    if (!Array.isArray(parsed) || parsed.some(name => typeof name !== 'string')) {
      throw new TypeError(`${spec.name}.null_fields_json must contain an array of column names`);
    }
    for (const name of parsed) explicitNulls.add(name);
  }
  for (const [name, kind] of Object.entries(spec.fields)) {
    const value = row[name];
    if (explicitNulls.has(name)) result[name] = null;
    else if (value !== null && value !== undefined) result[name] = decode(value, kind);
  }
  if (spec.extras) {
    const text = row.extra_json;
    if (typeof text !== 'string') throw new TypeError(`${spec.name}.extra_json is missing`);
    let extra: unknown;
    try {
      extra = JSON.parse(text);
    } catch {
      throw new Error(`${spec.name}.extra_json contains invalid JSON`);
    }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new TypeError(`${spec.name}.extra_json must be an object`);
    for (const [name, value] of Object.entries(extra as Entity)) {
      if (!(name in spec.fields) && value !== undefined) result[name] = value;
    }
  }
  return Object.assign(result, overrides);
}

/** Entity-owned keys, excluding synthetic columns such as pr_key/ordinal/kind. */
export function extraSet(spec: TableSpec): Set<string> {
  return new Set([...Object.keys(spec.fields), ...Object.keys(spec.auxiliaries ?? {})]);
}

export function asEntity(value: unknown): Entity | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Entity) : null;
}
