/** Analysis output parsing, fingerprints, normalization and decision syncing. */
import { z } from 'zod';
import { isReviewComment } from './comments.js';
import { parseJsonLoose } from './json.js';
import { assistantContent, textBlocks } from './session.js';
import { arrOf, hashString, isObject, prop, rec, type Obj } from './util.js';

export type Verdict = 'needs-fix' | 'no-fix' | 'uncertain';
export interface AnalysisItem {
  commentId: string;
  verdict: Verdict;
  reason: string;
  suggestion: string;
}
export interface NormalizedAnalysis {
  summary: string;
  items: AnalysisItem[];
}

export const ANALYSIS_SOURCE_VERSION = 'source-worktree-v2';
export function analysisFingerprint(comments: unknown): string {
  return `${aiCommentsFingerprint(comments || [])}|${ANALYSIS_SOURCE_VERSION}`;
}
/** A completed analysis is current only when it matches the comments fingerprint used to start it. */
export function isAnalysisCurrent(analysis: unknown, comments: unknown): boolean {
  return prop(analysis, 'status') === 'done' && prop(analysis, 'fingerprint') === analysisFingerprint(comments);
}

/** Whether this PR has used its single automatic analysis; legacy records are inferred from prior work. */
export function autoAnalysisUsed(analysis: unknown): boolean {
  const value = rec(analysis);
  if (typeof value.autoAnalyzed === 'boolean') return value.autoAnalyzed;
  return (
    arrOf(value.items).length > 0 ||
    Boolean(String(value.summary ?? '').trim() || String(value.sessionId ?? '').trim() || String(value.startedAt ?? '').trim()) ||
    value.status === 'error' ||
    value.status === 'running'
  );
}

export function aiCommentsFingerprint(comments: unknown): string {
  return hashString(
    JSON.stringify(
      arrOf<Obj>(comments)
        .filter(comment => comment && isReviewComment(comment) && !comment.resolved)
        .map(comment => ({
          id: String(comment.id ?? ''),
          body: String(comment.body ?? ''),
          path: String(comment.path ?? ''),
          line: comment.line ?? '',
          updatedAt: String(comment.updatedAt ?? comment.createdAt ?? '')
        }))
    )
  );
}

const AnalysisEnvelope = z
  .looseObject({ summary: z.unknown().optional(), items: z.unknown().optional(), comments: z.unknown().optional() })
  .refine(value => Array.isArray(value.items) || Array.isArray(value.comments) || typeof value.summary === 'string');
export function parseAnalysisJson(text: unknown): Obj | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const candidates = [...[...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(match => match[1].trim()).reverse(), raw];
  for (const candidate of candidates) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      parsed = parseJsonLoose(candidate);
    }
    const checked = AnalysisEnvelope.safeParse(parsed);
    if (checked.success) return checked.data;
  }
  return null;
}
export function extractAnalysisFromRecords(records: unknown): Obj | null {
  for (const record of arrOf(records)) {
    const content = assistantContent(prop(record, 'event') ?? record);
    const texts = Array.isArray(content) ? textBlocks(content) : typeof content === 'string' ? [content] : [];
    for (const text of texts) {
      const parsed = parseAnalysisJson(text);
      if (parsed) return parsed;
    }
  }
  return null;
}
function normalizeVerdict(value: unknown): Verdict {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (/^(?:needs[-_\s]?fix|needsfix|fix|must[-_\s]?fix|需修改|需修复|需要修复|待修复)$/.test(text)) return 'needs-fix';
  if (/^(?:no[-_\s]?fix|no[-_\s]?need|ignore|ignored|none|skip|无需修复|不用修复|不需要修复|无需修改|忽略|已解决)$/.test(text)) return 'no-fix';
  if (/^(?:uncertain|unknown|unsure|need[-_\s]?info|待确认|不确定|无法判断)$/.test(text)) return 'uncertain';
  if (/needs?[-_\s]?fix|需修复|需修改|需要修复/.test(text)) return 'needs-fix';
  if (/no[-_\s]?fix|无需|忽略/.test(text)) return 'no-fix';
  return 'uncertain';
}
export function normalizeAnalysis(raw: unknown, comments: unknown): NormalizedAnalysis {
  const source = rec(raw),
    rawItems = Array.isArray(source.items) ? source.items : arrOf(source.comments),
    byId = new Map<string, AnalysisItem>();
  for (const item of rawItems) {
    if (!isObject(item)) continue;
    const id = String(item.commentId ?? item.comment_id ?? item.id ?? '');
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      commentId: id,
      verdict: normalizeVerdict(item.verdict ?? item.decision ?? item.result),
      reason: String(item.reason ?? item.explanation ?? ''),
      suggestion: String(item.suggestion ?? item.fix ?? '')
    });
  }
  const unresolved = arrOf<Obj>(comments).filter(comment => comment && isReviewComment(comment) && !comment.resolved);
  const items = unresolved.map(comment => byId.get(String(comment.id)) ?? { commentId: String(comment.id), verdict: 'uncertain' as const, reason: 'Agent 未返回该意见的判定', suggestion: '' });
  return { summary: String(source.summary ?? source.overview ?? ''), items };
}
export function syncAnalysisDecisions(comments: unknown, items: unknown): boolean {
  const byId = new Map(arrOf(items).map(item => [String(prop(item, 'commentId') ?? ''), item] as const));
  let changed = false;
  for (const comment of arrOf<Obj>(comments)) {
    if (!isObject(comment)) continue;
    if (comment.resolved) {
      if (comment.decision !== 'ignored') {
        comment.decision = 'ignored';
        changed = true;
      }
      continue;
    }
    if (!isReviewComment(comment) || comment.manualDecision === true) continue;
    const item = byId.get(String(comment.id));
    if (!item) continue;
    const next = prop(item, 'verdict') === 'needs-fix' ? 'needs-fix' : 'ignored';
    if (comment.decision !== next) {
      comment.decision = next;
      changed = true;
    }
  }
  return changed;
}
