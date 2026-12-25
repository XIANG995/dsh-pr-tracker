export const API_BASE = '/pr-tracker/api';
export type Translate = (key: string) => string;

export interface Comment {
  id: string | number;
  author?: string;
  body?: string;
  path?: string;
  line?: number | null;
  createdAt?: string;
  url?: string;
  type?: string;
  resolved?: boolean;
  severity?: string;
  suggestion?: string;
  isAi?: boolean;
  isReview?: boolean;
  decision?: string;
  manualDecision?: boolean;
  isNew?: boolean;
  fileUrl?: string;
}
export interface Run {
  id?: string | number;
  runNumber?: string | number;
  name?: string;
  status?: string;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  event?: string;
  branch?: string;
  headSha?: string;
  head_sha?: string;
  sha?: string;
}
export interface AnalysisItem {
  commentId?: string | number;
  verdict?: string;
  reason?: string;
  suggestion?: string;
}
export interface Analysis {
  status?: string;
  summary?: string;
  items?: AnalysisItem[];
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  worktreeDir?: string;
  sourceCommit?: string;
  usedLatest?: boolean;
  stale?: boolean;
}
export interface NotifyPart {
  sentAt?: string;
  error?: string;
}
export interface Notify {
  pipeline?: NotifyPart;
  review?: NotifyPart;
  mergeable?: NotifyPart;
}
export interface Pr {
  key: string;
  repo?: string;
  number?: string | number;
  url?: string;
  title?: string;
  state?: string;
  branch?: string;
  base?: string;
  author?: string;
  headSha?: string;
  cwd?: string;
  repoPath?: string;
  workspaceDir?: string;
  createdAt?: string;
  recordedAt?: string;
  lastRefreshedAt?: string;
  error?: string;
  pipelineStatus?: string;
  pipelineUpdatedAt?: string;
  pipelineError?: string;
  runCount?: number;
  aiCount?: number;
  needsFixCount?: number;
  mergeable?: boolean;
  reviewPending?: boolean;
  newCount?: number;
  commentCount?: number;
  commentsPulledAt?: string;
  commentsError?: string;
  analysis?: Analysis;
  analysisStatus?: string;
  fixWorktreeDir?: string;
  fixBranch?: string;
  fixSessionId?: string;
  fixDirty?: boolean;
  fixStale?: boolean;
  cleanupWarning?: string;
  notify?: Notify;
  pipeline?: { status?: string; updatedAt?: string; error?: string; runs?: Run[] };
  runs?: Run[];
  comments?: Comment[];
}
export interface Snapshot {
  prs: Pr[];
  authError: string;
  updatedAt: string;
  configured: boolean | null;
}
export interface PublicConfig {
  localRepoRoot?: string;
  localPathTemplates?: string[];
  pollIntervalSeconds?: number;
  pollWindowStart?: string;
  pollWindowEnd?: string;
  autoAnalysis?: boolean;
  deleteFixBranchOnMerge?: boolean;
  analysisTimeoutSeconds?: number;
  analysisModel?: { provider?: string; model?: string } | string | null;
  installDependencies?: string;
}
export interface ModelGroup {
  id?: string;
  name?: string;
  models?: { id?: string | number; name?: string }[];
}
export interface ModelCatalog {
  groups?: ModelGroup[];
}
export interface ApiData {
  ok?: boolean;
  error?: string;
  state?: Partial<Snapshot> | null;
  pr?: Pr | null;
  warning?: string;
  existing?: boolean;
  sessionId?: string;
  config?: PublicConfig;
  [key: string]: unknown;
}

export const EMPTY_SNAPSHOT: Snapshot = { prs: [], authError: '', updatedAt: '', configured: null };

export async function apiRequest(route: string, options: { method?: string; body?: string } = {}): Promise<ApiData> {
  const headers: Record<string, string> = options.body !== undefined ? { 'content-type': 'application/json' } : {};
  const response = await fetch(`${API_BASE}${route}`, { credentials: 'same-origin', ...options, ...(options.body !== undefined ? { headers } : {}) });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!data || typeof data !== 'object') throw new Error(`后端返回了无法解析的响应（HTTP ${response.status}）`);
  const result = data as ApiData;
  if (!response.ok && result.ok !== false) return { ...result, ok: false, error: result.error || `HTTP ${response.status}` };
  return result;
}

export function errorMessage(err: unknown): string {
  const message = typeof err === 'object' && err !== null && 'message' in err ? (err as { message?: unknown }).message : undefined;
  return String(message || err);
}

export function mergeSnapshot(old: Snapshot, next: Partial<Snapshot> | null | undefined): Snapshot {
  if (!next) return old;
  return {
    prs: Array.isArray(next.prs) ? next.prs : old.prs,
    authError: typeof next.authError === 'string' ? next.authError : old.authError,
    updatedAt: typeof next.updatedAt === 'string' ? next.updatedAt : old.updatedAt,
    configured: typeof next.configured === 'boolean' ? next.configured : old.configured
  };
}

export function formatTime(value: unknown): string {
  if (!value) return '—';
  const raw = String(value);
  let date: Date;
  if (typeof value === 'number' || /^\d{10,13}$/.test(raw)) {
    const numeric = Number(raw);
    date = new Date(raw.length < 13 ? numeric * 1000 : numeric);
  } else date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString();
}

export function safeLinkUrl(url: unknown): string {
  const value = String(url || '').trim();
  return /^(?:https?:\/\/|mailto:)/i.test(value) ? value : '';
}

export function stateLabel(t: Translate, state?: string): string {
  const known = ['open', 'merged', 'closed'].includes(state || '') ? state : 'unknown';
  return t(`state.${known}`);
}

export function pipelineLabel(t: Translate, status?: string): string {
  const known = ['success', 'failed', 'running', 'canceled', 'skipped', 'none'].includes(status || '') ? status : 'unknown';
  return t(`pipeline.${known}`);
}

export function verdictLabel(t: Translate, verdict?: string): string {
  return t(`verdict.${['needs-fix', 'no-fix', 'uncertain', 'resolved', 'pending'].includes(verdict || '') ? verdict : 'pending'}`);
}

export function verdictTone(verdict?: string): string {
  return verdict === 'needs-fix' ? 'needs' : verdict === 'resolved' ? 'resolved' : verdict === 'no-fix' ? 'success' : verdict === 'uncertain' ? 'running' : 'neutral';
}

export async function copyToClipboard(url: unknown): Promise<boolean> {
  const text = String(url || '').trim();
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
    } else if (typeof document !== 'undefined') {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      document.body.removeChild(area);
      if (!ok) return false;
    } else return false;
    return true;
  } catch {
    return false;
  }
}
