import {
  apiResponseSchema,
  type ApiData,
  type Comment,
  type Run,
  type AnalysisItem,
  type AgentSuggestion,
  type Analysis,
  type NotifyPart,
  type Notify,
  type Pr,
  type PrSummary,
  type Snapshot,
  type PublicConfig,
  type ModelGroup,
  type ModelCatalog
} from '../shared/contracts.js';

export type {
  ApiData,
  Comment,
  Run,
  AnalysisItem,
  AgentSuggestion,
  Analysis,
  NotifyPart,
  Notify,
  Pr,
  PrSummary,
  Snapshot,
  PublicConfig,
  ModelGroup,
  ModelCatalog
};

export const API_BASE = '/pr-tracker/api';
export type Translate = (key: string) => string;

export const EMPTY_SNAPSHOT: Snapshot = { prs: [], authError: '', updatedAt: '', configured: null };

/**
 * The single HTTP gateway for the client. Server payloads are parsed against
 * the shared contract here instead of being cast to a UI-local interface.
 */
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
  const parsed = apiResponseSchema.safeParse(data);
  if (!parsed.success) throw new Error(`后端响应不符合接口约定（HTTP ${response.status}）`);
  const result = parsed.data;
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
    ...old,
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
