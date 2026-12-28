import {
  analysisFingerprint,
  autoAnalysisUsed,
  isAiReviewPending,
  isPrMergeable,
  normalizeAgentSuggestion,
  normalizeComment,
  syncSuggestionResolution,
  type AgentSuggestion
} from './core.js';
import { emptyPipeline, normalizeFix, normalizeNotify, type Pr } from './config.js';
import { asRecord } from './shared/util.js';

const storedAnalysisTextFields = ['fingerprint', 'summary', 'sessionId', 'startedAt', 'finishedAt', 'error', 'worktreeDir', 'sourceCommit'];
const summaryTextFields = [
  'branch',
  'base',
  'author',
  'headRepoUrl',
  'cwd',
  'repoPath',
  'workspaceDir',
  'createdAt',
  'recordedAt',
  'lastRefreshedAt',
  'error',
  'commentsPulledAt',
  'commentsError',
  'cleanupWarning'
];

function analysisView(pr: Pr): Pr {
  const source = asRecord(pr.analysis),
    view: Pr = {
      status: source.status || 'idle',
      items: Array.isArray(source.items) ? source.items.map((item: any) => ({ ...item })) : [],
      suggestions: Array.isArray(source.suggestions) ? source.suggestions.map((item: any) => ({ ...item })) : [],
      usedLatest: Boolean(source.usedLatest),
      stale: Boolean(source.fingerprint && source.fingerprint !== analysisFingerprint(pr.comments || []))
    };
  for (const key of storedAnalysisTextFields) view[key] = source[key] || '';
  return view;
}

export function normalizeStoredPr(pr: Pr): Pr {
  const raw: any = asRecord(pr?.analysis),
    str = (value: unknown): string => (typeof value === 'string' ? value : '');
  const items = Array.isArray(raw.items)
    ? raw.items
        .map((item: any) => ({
          commentId: String(item?.commentId ?? item?.comment_id ?? item?.id ?? ''),
          verdict: ['needs-fix', 'no-fix', 'uncertain'].includes(item?.verdict) ? item.verdict : 'uncertain',
          reason: String(item?.reason ?? ''),
          suggestion: String(item?.suggestion ?? '')
        }))
        .filter((item: any) => item.commentId)
    : [];
  const analysis: any = {
    status: ['idle', 'running', 'done', 'error'].includes(raw.status) ? raw.status : 'idle',
    items,
    usedLatest: raw.usedLatest === true,
    autoAnalyzed: autoAnalysisUsed(raw)
  };
  for (const key of storedAnalysisTextFields) analysis[key] = str(raw[key]);
  const hasStoredSuggestions = Array.isArray(raw.suggestions);
  if (analysis.status === 'running') {
    analysis.status = 'idle';
    analysis.startedAt = '';
    analysis.error = '';
  }
  const pipeline =
    pr?.pipeline && typeof pr.pipeline === 'object'
      ? {
          runs: Array.isArray(pr.pipeline.runs)
            ? pr.pipeline.runs.map((run: any) => {
                const item = { ...run, headSha: String(run.headSha || run.head_sha || run.sha || '') };
                if (!item.url && item.id && /^[^/\s]+\/[^/\s]+$/.test(String(pr?.repo ?? ''))) item.url = `https://gitcode.com/${pr.repo}/actions/runs/${item.id}`;
                return item;
              })
            : [],
          status: pr.pipeline.status || 'none',
          updatedAt: pr.pipeline.updatedAt || '',
          error: pr.pipeline.error || ''
        }
      : { ...emptyPipeline(), status: pr?.pipelineHint || 'none' };
  const comments = Array.isArray(pr?.comments)
    ? pr.comments.map((comment: any, index: number) => {
        const normalized = normalizeComment(comment, pr?.repo, pr?.number ?? '', index),
          analyzed = items.find((item: any) => item.commentId === String(comment?.id));
        let verdict = comment?.decision;
        if (comment?.manualDecision !== true) {
          if (analysis.status === 'done' && analyzed) verdict = analyzed.verdict;
          else if (normalized.decision !== 'needs-fix' || comment?.decision !== 'needs-fix') verdict = 'ignored';
        }
        const decision = normalized.isReview && !normalized.resolved && verdict === 'needs-fix' ? 'needs-fix' : 'ignored';
        return { ...normalized, decision, manualDecision: Boolean(comment?.manualDecision), isNew: Boolean(comment?.isNew) };
      })
    : [];
  const byId = new Map<string, AgentSuggestion>();
  for (const value of hasStoredSuggestions ? raw.suggestions : items) {
    const suggestion = normalizeAgentSuggestion(value);
    if (suggestion && !byId.has(suggestion.commentId)) byId.set(suggestion.commentId, suggestion);
  }
  analysis.suggestions = [...byId.values()];
  syncSuggestionResolution(analysis.suggestions, comments);
  const headRepo = String(pr?.headRepo || pr?.repo || '');
  return {
    ...pr,
    cwd: pr?.cwd || '',
    repoPath: pr?.repoPath || '',
    headRepo,
    headOwner: String(pr?.headOwner || headRepo.split('/')[0] || ''),
    headRepoUrl: String(pr?.headRepoUrl || ''),
    workspaceDir: String(pr?.workspaceDir || ''),
    fix: normalizeFix(pr?.fix),
    pipeline,
    comments,
    analysis,
    notify: normalizeNotify(pr?.notify)
  };
}
export function summarizePr(pr: Pr): Pr {
  const comments = Array.isArray(pr.comments) ? pr.comments : [],
    ai = comments.filter((comment: any) => comment.isAi && comment.isReview);
  const needs = ai.filter((comment: any) => comment.decision === 'needs-fix'),
    analysis = analysisView(pr);
  const summary: Pr = {
    key: pr.key,
    repo: pr.repo,
    owner: pr.owner,
    repoName: pr.repoName,
    number: pr.number,
    url: pr.url,
    title: pr.title || `PR #${pr.number}`,
    state: pr.state || 'unknown',
    headRepo: pr.headRepo || pr.repo || '',
    headOwner: pr.headOwner || String(pr.headRepo || pr.repo || '').split('/')[0] || '',
    pipelineStatus: pr.pipeline?.status || pr.pipelineHint || 'none',
    pipelineUpdatedAt: pr.pipeline?.updatedAt || '',
    pipelineError: pr.pipeline?.error || '',
    runCount: pr.pipeline?.runs?.length || 0,
    aiCount: ai.length,
    needsFixCount: needs.length,
    mergeable: isPrMergeable(pr),
    reviewPending: isAiReviewPending(comments),
    newCount: ai.filter((comment: any) => comment.isNew && comment.decision === 'needs-fix').length,
    commentCount: comments.length,
    analysisStatus: analysis.status || 'idle',
    analysisItemCount: analysis.items.length,
    analysisStale: analysis.stale,
    analysisUsedLatest: Boolean(analysis.usedLatest),
    fixWorktreeDir: pr.fix?.worktreeDir || '',
    fixBranch: pr.fix?.branch || '',
    fixSessionId: pr.fix?.sessionId || '',
    fixStale: Boolean(pr.fix?.stale),
    fixDirty: Boolean(pr.fix?.dirty),
    notify: normalizeNotify(pr.notify)
  };
  for (const key of summaryTextFields) summary[key] = pr[key] || '';
  for (const key of ['summary', 'error', 'startedAt', 'finishedAt', 'worktreeDir', 'sourceCommit']) {
    const suffix = `${key[0].toUpperCase()}${key.slice(1)}`;
    summary[`analysis${suffix}`] = analysis[key];
  }
  return summary;
}
export function detailPr(pr: Pr): Pr {
  const runs = (pr.pipeline?.runs || []).slice();
  return {
    ...summarizePr(pr),
    pipelineHint: pr.pipelineHint || '',
    pipeline: { status: pr.pipeline?.status || pr.pipelineHint || 'none', updatedAt: pr.pipeline?.updatedAt || '', error: pr.pipeline?.error || '', runs },
    runs,
    comments: (pr.comments || []).map((comment: any) => ({ ...comment })),
    analysis: analysisView(pr),
    fix: normalizeFix(pr.fix)
  };
}
