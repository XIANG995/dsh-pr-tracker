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
    fingerprint: str(raw.fingerprint),
    summary: str(raw.summary),
    items,
    sessionId: str(raw.sessionId),
    startedAt: str(raw.startedAt),
    finishedAt: str(raw.finishedAt),
    error: str(raw.error),
    worktreeDir: str(raw.worktreeDir),
    sourceCommit: str(raw.sourceCommit),
    usedLatest: raw.usedLatest === true,
    autoAnalyzed: autoAnalysisUsed(raw)
  };
  const hasStoredSuggestions = Array.isArray(raw.suggestions),
    storedSuggestions = new Map<string, AgentSuggestion>();
  if (hasStoredSuggestions) {
    for (const value of raw.suggestions) {
      const suggestion = normalizeAgentSuggestion(value);
      if (suggestion && !storedSuggestions.has(suggestion.commentId)) storedSuggestions.set(suggestion.commentId, suggestion);
    }
  }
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
        let decision = 'ignored';
        if (normalized.isReview && !normalized.resolved)
          decision =
            comment?.manualDecision === true
              ? comment.decision === 'needs-fix'
                ? 'needs-fix'
                : 'ignored'
              : analysis.status === 'done' && analyzed
                ? analyzed.verdict === 'needs-fix'
                  ? 'needs-fix'
                  : 'ignored'
                : normalized.decision === 'needs-fix' && comment?.decision === 'needs-fix'
                  ? 'needs-fix'
                  : 'ignored';
        return { ...normalized, decision, manualDecision: Boolean(comment?.manualDecision), isNew: Boolean(comment?.isNew) };
      })
    : [];
  if (hasStoredSuggestions) {
    const suggestions = [...storedSuggestions.values()];
    syncSuggestionResolution(suggestions, comments);
    analysis.suggestions = suggestions;
  } else {
    // Fallback for callers providing only analysis items; derive the live
    // resolved state from the current comments.
    const byId = new Map(comments.map((comment: any) => [String(comment.id), comment])),
      fallback = new Map<string, AgentSuggestion>();
    for (const item of items) {
      if (fallback.has(item.commentId)) continue;
      fallback.set(item.commentId, { ...item, resolved: Boolean(byId.get(item.commentId)?.resolved), updatedAt: '' });
    }
    analysis.suggestions = [...fallback.values()];
  }
  const { ...restPr } = pr || {},
    headRepo = String(pr?.headRepo || pr?.repo || '');
  return {
    ...restPr,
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
    analysis = asRecord(pr.analysis),
    fingerprint = analysisFingerprint(comments);
  return {
    key: pr.key,
    repo: pr.repo,
    owner: pr.owner,
    repoName: pr.repoName,
    number: pr.number,
    url: pr.url,
    title: pr.title || `PR #${pr.number}`,
    state: pr.state || 'unknown',
    branch: pr.branch || '',
    base: pr.base || '',
    author: pr.author || '',
    headRepo: pr.headRepo || pr.repo || '',
    headOwner: pr.headOwner || String(pr.headRepo || pr.repo || '').split('/')[0] || '',
    headRepoUrl: pr.headRepoUrl || '',
    cwd: pr.cwd || '',
    repoPath: pr.repoPath || '',
    workspaceDir: pr.workspaceDir || '',
    createdAt: pr.createdAt || '',
    recordedAt: pr.recordedAt || '',
    lastRefreshedAt: pr.lastRefreshedAt || '',
    error: pr.error || '',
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
    commentsPulledAt: pr.commentsPulledAt || '',
    commentsError: pr.commentsError || '',
    analysisStatus: analysis.status || 'idle',
    analysisSummary: analysis.summary || '',
    analysisError: analysis.error || '',
    analysisStartedAt: analysis.startedAt || '',
    analysisFinishedAt: analysis.finishedAt || '',
    analysisItemCount: Array.isArray(analysis.items) ? analysis.items.length : 0,
    analysisStale: Boolean(analysis.fingerprint && analysis.fingerprint !== fingerprint),
    analysisWorktreeDir: analysis.worktreeDir || '',
    analysisSourceCommit: analysis.sourceCommit || '',
    analysisUsedLatest: Boolean(analysis.usedLatest),
    fixWorktreeDir: pr.fix?.worktreeDir || '',
    fixBranch: pr.fix?.branch || '',
    fixSessionId: pr.fix?.sessionId || '',
    fixStale: Boolean(pr.fix?.stale),
    fixDirty: Boolean(pr.fix?.dirty),
    cleanupWarning: pr.cleanupWarning || '',
    notify: normalizeNotify(pr.notify)
  };
}
export function detailPr(pr: Pr): Pr {
  const runs = (pr.pipeline?.runs || []).slice(),
    analysis = asRecord(pr.analysis);
  return {
    ...summarizePr(pr),
    pipelineHint: pr.pipelineHint || '',
    pipeline: { status: pr.pipeline?.status || pr.pipelineHint || 'none', updatedAt: pr.pipeline?.updatedAt || '', error: pr.pipeline?.error || '', runs },
    runs,
    comments: (pr.comments || []).map((comment: any) => ({ ...comment })),
    analysis: {
      status: analysis.status || 'idle',
      fingerprint: analysis.fingerprint || '',
      summary: analysis.summary || '',
      items: Array.isArray(analysis.items) ? analysis.items.map((item: any) => ({ ...item })) : [],
      suggestions: Array.isArray(analysis.suggestions) ? analysis.suggestions.map((item: any) => ({ ...item })) : [],
      sessionId: analysis.sessionId || '',
      startedAt: analysis.startedAt || '',
      finishedAt: analysis.finishedAt || '',
      error: analysis.error || '',
      worktreeDir: analysis.worktreeDir || '',
      sourceCommit: analysis.sourceCommit || '',
      usedLatest: Boolean(analysis.usedLatest),
      stale: Boolean(analysis.fingerprint && analysis.fingerprint !== analysisFingerprint(pr.comments || []))
    },
    fix: normalizeFix(pr.fix)
  };
}
