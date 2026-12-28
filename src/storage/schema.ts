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

export function columnsOf(spec: TableSpec): string[] {
  const auxiliaries = Object.keys(spec.auxiliaries ?? {});
  const auxiliariesFirst = spec.primaryKey.length > 1;
  return [...new Set([
    ...spec.primaryKey,
    ...(auxiliariesFirst ? auxiliaries : []),
    ...Object.keys(spec.fields),
    ...(auxiliariesFirst ? [] : auxiliaries),
    ...(spec.extras ? ['extra_json'] : []),
    'null_fields_json'
  ])];
}

function ddlColumn(spec: TableSpec, name: string): string {
  if (name === 'extra_json') return "extra_json TEXT NOT NULL DEFAULT '{}'";
  if (name === 'null_fields_json') return "null_fields_json TEXT NOT NULL DEFAULT '[]'";
  const kind = spec.fields[name] ?? spec.auxiliaries?.[name];
  const type = name === 'ordinal' || name === 'position' || kind === 'bool' ? 'INTEGER' : kind === 'any' ? '' : 'TEXT';
  const primary = spec.primaryKey.includes(name);
  const constraint = primary ? (spec.primaryKey.length === 1 ? ' PRIMARY KEY' : ' NOT NULL') : spec.auxiliaries?.[name] ? ' NOT NULL' : '';
  const reference = name === 'pr_key' ? ' REFERENCES tracker_prs(key) ON DELETE CASCADE' : '';
  const defaultValue = spec.auxiliaries?.[name] === 'bool' ? ' DEFAULT 0' : '';
  return `${name}${type ? ` ${type}` : ''}${constraint}${reference}${defaultValue}`;
}

function tableDdl(spec: TableSpec): string {
  const primaryKey = spec.primaryKey.length > 1 ? `,\n    PRIMARY KEY (${spec.primaryKey.join(', ')})` : '';
  return `  CREATE TABLE IF NOT EXISTS ${spec.name} (\n    ${columnsOf(spec).map(name => ddlColumn(spec, name)).join(',\n    ')}${primaryKey}\n  );`;
}

export const NORMALIZED_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${META_TABLE} (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  ${tableDdl(PR_SPEC)}
  ${tableDdl(FIX_SPEC)}
  ${tableDdl(PIPELINE_SPEC)}
  ${tableDdl(RUN_SPEC)}
  ${tableDdl(COMMENT_SPEC)}
  ${tableDdl(ANALYSIS_SPEC)}
  ${tableDdl(ANALYSIS_ITEM_SPEC)}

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

  ${tableDdl(AGENT_SUGGESTION_SPEC)}
  ${tableDdl(NOTIFICATION_SPEC)}

  CREATE INDEX IF NOT EXISTS idx_tracker_prs_branch ON tracker_prs(repo, branch);
  CREATE INDEX IF NOT EXISTS idx_tracker_prs_state ON tracker_prs(state);
  CREATE INDEX IF NOT EXISTS idx_tracker_runs_identity ON tracker_pipeline_runs(pr_key, id);
  CREATE INDEX IF NOT EXISTS idx_tracker_analysis_runs_pr ON tracker_analysis_runs(pr_key, started_at);
  CREATE INDEX IF NOT EXISTS idx_tracker_comments_decision ON tracker_comments(pr_key, decision);
  CREATE INDEX IF NOT EXISTS idx_tracker_comments_id ON tracker_comments(pr_key, id);
  CREATE INDEX IF NOT EXISTS idx_tracker_agent_suggestions_resolved ON tracker_agent_suggestions(pr_key, resolved);
  CREATE INDEX IF NOT EXISTS idx_tracker_notifications_kind ON tracker_notifications(kind);
`;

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
  for (const [name, kind] of [...Object.entries(spec.fields), ...Object.entries(spec.auxiliaries ?? {})]) {
    if (!(name in spec.fields) && !(name in source)) continue;
    const value = source[name];
    if (value === null) nullFields.push(name);
    row[name] = encode(value, kind);
  }
  if (spec.extras) {
    const extra: Entity = {};
    for (const [name, value] of Object.entries(source)) if (!known.has(name) && value !== undefined) extra[name] = value;
    row.extra_json = JSON.stringify(extra);
  }
  row.null_fields_json = JSON.stringify(nullFields);
  return row;
}

function parseJsonText(value: unknown, spec: TableSpec, column: string, typeError: string): unknown {
  if (typeof value !== 'string') throw new TypeError(typeError);
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${spec.name}.${column} contains invalid JSON`);
  }
}

/** Rebuild one entity, including only columns that were present. */
export function restoreRow(row: Entity, spec: TableSpec, overrides: Entity = {}): Entity {
  const result: Entity = {};
  const explicitNulls = new Set<string>();
  const marker = row.null_fields_json;
  if (marker !== null && marker !== undefined) {
    const parsed = parseJsonText(marker, spec, 'null_fields_json', `${spec.name}.null_fields_json must contain JSON text`);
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
    const extra = parseJsonText(text, spec, 'extra_json', `${spec.name}.extra_json is missing`);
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
