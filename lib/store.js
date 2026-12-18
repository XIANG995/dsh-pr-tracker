import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 2;

function ensureDir(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

function json(value) {
  return JSON.stringify(value ?? null);
}

function parseJson(text, fallback) {
  try {
    const value = JSON.parse(String(text ?? ''));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function text(value) {
  return value == null ? '' : String(value);
}

function boolInt(value) {
  return value ? 1 : 0;
}

function createSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prs (
      key TEXT PRIMARY KEY,
      repo TEXT,
      number INTEGER,
      title TEXT,
      state TEXT,
      author TEXT,
      url TEXT,
      head_sha TEXT,
      branch TEXT,
      base TEXT,
      workspace_dir TEXT,
      head_repo TEXT,
      head_repo_url TEXT,
      data_json TEXT NOT NULL,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS pipeline_runs (
      pr_key TEXT NOT NULL REFERENCES prs(key) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      run_number TEXT,
      name TEXT,
      status TEXT,
      head_sha TEXT,
      branch TEXT,
      event TEXT,
      url TEXT,
      created_at TEXT,
      updated_at TEXT,
      data_json TEXT NOT NULL,
      PRIMARY KEY (pr_key, run_id)
    );
    CREATE INDEX IF NOT EXISTS idx_pipeline_runs_head ON pipeline_runs(pr_key, head_sha);
    CREATE TABLE IF NOT EXISTS comments (
      pr_key TEXT NOT NULL REFERENCES prs(key) ON DELETE CASCADE,
      comment_id TEXT NOT NULL,
      author TEXT,
      path TEXT,
      line TEXT,
      comment_type TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      is_ai INTEGER NOT NULL DEFAULT 0,
      is_review INTEGER NOT NULL DEFAULT 0,
      severity TEXT,
      decision TEXT,
      manual_decision INTEGER NOT NULL DEFAULT 0,
      is_new INTEGER NOT NULL DEFAULT 0,
      comment_url TEXT,
      file_url TEXT,
      created_at TEXT,
      updated_at TEXT,
      data_json TEXT NOT NULL,
      PRIMARY KEY (pr_key, comment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_comments_decision ON comments(pr_key, decision);
    CREATE TABLE IF NOT EXISTS pr_analysis (
      pr_key TEXT PRIMARY KEY REFERENCES prs(key) ON DELETE CASCADE,
      status TEXT,
      fingerprint TEXT,
      summary TEXT,
      session_id TEXT,
      started_at TEXT,
      finished_at TEXT,
      error TEXT,
      worktree_dir TEXT,
      source_commit TEXT,
      used_latest INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS analysis_items (
      pr_key TEXT NOT NULL REFERENCES prs(key) ON DELETE CASCADE,
      comment_id TEXT NOT NULL,
      verdict TEXT,
      reason TEXT,
      suggestion TEXT,
      data_json TEXT NOT NULL,
      PRIMARY KEY (pr_key, comment_id)
    );
    CREATE TABLE IF NOT EXISTS notifications (
      pr_key TEXT NOT NULL REFERENCES prs(key) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      fingerprint TEXT,
      sent_at TEXT,
      message_id TEXT,
      chat_id TEXT,
      error TEXT,
      last_attempt_at TEXT,
      PRIMARY KEY (pr_key, kind)
    );
  `);
  const ensureColumn = (table, column, definition) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((item) => item.name);
    if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  ensureColumn('prs', 'workspace_dir', 'TEXT');
  ensureColumn('prs', 'head_repo', 'TEXT');
  ensureColumn('prs', 'head_repo_url', 'TEXT');
  ensureColumn('pr_analysis', 'worktree_dir', 'TEXT');
  ensureColumn('pr_analysis', 'source_commit', 'TEXT');
  ensureColumn('pr_analysis', 'used_latest', 'INTEGER NOT NULL DEFAULT 0');
  db.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(SCHEMA_VERSION, new Date().toISOString());
}

export function openStore(dbPath) {
  ensureDir(dbPath);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  createSchema(db);

  const loadState = () => {
    const rows = db.prepare('SELECT * FROM prs ORDER BY updated_at IS NULL, updated_at, key').all();
    const runsStmt = db.prepare('SELECT * FROM pipeline_runs WHERE pr_key = ? ORDER BY run_id');
    const commentsStmt = db.prepare('SELECT * FROM comments WHERE pr_key = ? ORDER BY rowid');
    const analysisStmt = db.prepare('SELECT * FROM pr_analysis WHERE pr_key = ?');
    const itemsStmt = db.prepare('SELECT * FROM analysis_items WHERE pr_key = ? ORDER BY rowid');
    const notifyStmt = db.prepare('SELECT * FROM notifications WHERE pr_key = ?');
    const prs = rows.map((row) => {
      const pr = parseJson(row.data_json, {});
      const runs = runsStmt.all(row.key).map((item) => parseJson(item.data_json, {}));
      const comments = commentsStmt.all(row.key).map((item) => parseJson(item.data_json, {}));
      const analysisRow = analysisStmt.get(row.key);
      const analysis = analysisRow ? parseJson(analysisRow.data_json, {}) : {
        status: 'idle', fingerprint: '', summary: '', items: [],
        sessionId: '', startedAt: '', finishedAt: '', error: '',
        worktreeDir: '', sourceCommit: '', usedLatest: false,
      };
      analysis.items = itemsStmt.all(row.key).map((item) => parseJson(item.data_json, {}));
      analysis.worktreeDir = text(analysis.worktreeDir || analysisRow?.worktree_dir);
      analysis.sourceCommit = text(analysis.sourceCommit || analysisRow?.source_commit);
      analysis.usedLatest = Boolean(analysis.usedLatest || analysisRow?.used_latest);
      const notifyRows = notifyStmt.all(row.key);
      const notify = { pipeline: {}, review: {} };
      for (const item of notifyRows) {
        notify[item.kind] = {
          fingerprint: text(item.fingerprint),
          sentAt: text(item.sent_at),
          messageId: text(item.message_id),
          chatId: text(item.chat_id),
          error: text(item.error),
          lastAttemptAt: text(item.last_attempt_at),
        };
      }
      return {
        ...pr,
        key: row.key,
        repo: text(pr.repo || row.repo),
        number: pr.number ?? row.number,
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
        pipeline: {
          ...(pr.pipeline && typeof pr.pipeline === 'object' ? pr.pipeline : {}),
          runs,
        },
        comments,
        analysis,
        notify,
      };
    });
    const meta = new Map(db.prepare('SELECT key, value FROM meta').all().map((row) => [row.key, row.value]));
    return {
      prs,
      authError: meta.get('authError') || '',
      updatedAt: meta.get('updatedAt') || '',
    };
  };

  const saveState = (state, options = {}) => {
    const prs = Array.isArray(state?.prs) ? state.prs : [];
    const insertPr = db.prepare(`
      INSERT OR REPLACE INTO prs (key, repo, number, title, state, author, url, head_sha, branch, base,
        workspace_dir, head_repo, head_repo_url, data_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRun = db.prepare(`
      INSERT OR REPLACE INTO pipeline_runs (pr_key, run_id, run_number, name, status, head_sha, branch, event, url, created_at, updated_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertComment = db.prepare(`
      INSERT OR REPLACE INTO comments (pr_key, comment_id, author, path, line, comment_type, resolved, is_ai, is_review, severity,
        decision, manual_decision, is_new, comment_url, file_url, created_at, updated_at, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertAnalysis = db.prepare(`
      INSERT OR REPLACE INTO pr_analysis (pr_key, status, fingerprint, summary, session_id, started_at, finished_at, error,
        worktree_dir, source_commit, used_latest, data_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertItem = db.prepare(`
      INSERT OR REPLACE INTO analysis_items (pr_key, comment_id, verdict, reason, suggestion, data_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertNotify = db.prepare(`
      INSERT OR REPLACE INTO notifications (pr_key, kind, fingerprint, sent_at, message_id, chat_id, error, last_attempt_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec('DELETE FROM prs;');
      for (const pr of prs) {
        const key = text(pr.key);
        if (!key) continue;
        const runs = Array.isArray(pr.pipeline?.runs) ? pr.pipeline.runs : [];
        const prData = {
          ...pr,
          pipeline: { ...(pr.pipeline && typeof pr.pipeline === 'object' ? pr.pipeline : {}), runs: [] },
        };
        delete prData.comments;
        delete prData.analysis;
        delete prData.notify;
        insertPr.run(
          key,
          text(pr.repo),
          Number.isFinite(Number(pr.number)) ? Number(pr.number) : null,
          text(pr.title),
          text(pr.state),
          text(pr.author),
          text(pr.url),
          text(pr.headSha || pr.head_sha),
          text(pr.branch),
          text(pr.base),
          text(pr.workspaceDir),
          text(pr.headRepo),
          text(pr.headRepoUrl),
          JSON.stringify(prData),
          text(pr.updatedAt || pr.recordedAt || pr.createdAt || ''),
        );
        runs.forEach((run, index) => {
          const runId = text(run?.id ?? run?.runId ?? run?.workflowRunId ?? index);
          insertRun.run(
            key,
            runId,
            text(run?.runNumber ?? run?.run_number),
            text(run?.name),
            text(run?.status),
            text(run?.headSha ?? run?.head_sha),
            text(run?.branch),
            text(run?.event),
            text(run?.url),
            text(run?.createdAt ?? run?.created_at),
            text(run?.updatedAt ?? run?.updated_at),
            JSON.stringify(run ?? {}),
          );
        });
        const comments = Array.isArray(pr.comments) ? pr.comments : [];
        comments.forEach((comment, index) => {
          const commentId = text(comment?.id ?? index);
          insertComment.run(
            key,
            commentId,
            text(comment?.author),
            text(comment?.path),
            text(comment?.line),
            text(comment?.type ?? comment?.commentType),
            boolInt(comment?.resolved),
            boolInt(comment?.isAi),
            boolInt(comment?.isReview),
            text(comment?.severity),
            text(comment?.decision),
            boolInt(comment?.manualDecision),
            boolInt(comment?.isNew),
            text(comment?.commentUrl ?? comment?.url),
            text(comment?.fileUrl),
            text(comment?.createdAt ?? comment?.created_at),
            text(comment?.updatedAt ?? comment?.updated_at),
            JSON.stringify(comment ?? {}),
          );
        });
        const analysis = pr.analysis && typeof pr.analysis === 'object' ? pr.analysis : {};
        insertAnalysis.run(
          key,
          text(analysis.status),
          text(analysis.fingerprint),
          text(analysis.summary),
          text(analysis.sessionId),
          text(analysis.startedAt),
          text(analysis.finishedAt),
          text(analysis.error),
          text(analysis.worktreeDir),
          text(analysis.sourceCommit),
          boolInt(analysis.usedLatest),
          JSON.stringify(analysis),
        );
        const items = Array.isArray(analysis.items) ? analysis.items : [];
        items.forEach((item) => {
          const commentId = text(item?.commentId);
          if (!commentId) return;
          insertItem.run(key, commentId, text(item?.verdict), text(item?.reason), text(item?.suggestion), JSON.stringify(item));
        });
        const notify = pr.notify && typeof pr.notify === 'object' ? pr.notify : {};
        for (const kind of ['pipeline', 'review']) {
          const item = notify[kind] && typeof notify[kind] === 'object' ? notify[kind] : {};
          insertNotify.run(
            key,
            kind,
            text(item.fingerprint),
            text(item.sentAt),
            text(item.messageId),
            text(item.chatId),
            text(item.error),
            text(item.lastAttemptAt),
          );
        }
      }
      const metaStmt = db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      metaStmt.run('authError', text(state?.authError));
      metaStmt.run('updatedAt', text(state?.updatedAt));
      db.exec('COMMIT;');
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw error;
    }

  };

  const getMeta = (key) => {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : null;
  };

  const setMeta = (key, value) => {
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, text(value));
  };

  const count = (table) => {
    if (!['prs', 'pipeline_runs', 'comments', 'analysis_items', 'notifications'].includes(table)) return 0;
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    return Number(row?.n || 0);
  };

  return {
    db,
    dbPath,
    loadState,
    saveState,
    getMeta,
    setMeta,
    count,
    close: () => db.close(),
  };
}
