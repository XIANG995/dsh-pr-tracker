import { copyToClipboard, formatTime, type Comment, type Pr, type Run, type Translate } from '../api.js';

export interface RunGroup {
  sha: string;
  runs: Run[];
  latest: number;
}

export function notifyLine(t: Translate, item: { sentAt?: string; error?: string } | undefined): string {
  if (!item) return t('notifyNotSent');
  const parts: string[] = [];
  if (item.sentAt) parts.push(`${t('notifySent')}: ${formatTime(item.sentAt)}`);
  if (item.error) parts.push(`${t('notifyError')}: ${item.error}`);
  return parts.length > 0 ? parts.join(' · ') : t('notifyNotSent');
}

export function sortPrsByTime(prs: Pr[]): Pr[] {
  return [...prs].sort((a, b) => {
    const ta = Date.parse(a.createdAt || a.recordedAt || '') || 0;
    const tb = Date.parse(b.createdAt || b.recordedAt || '') || 0;
    if (tb !== ta) return tb - ta;
    return String(b.recordedAt || '').localeCompare(String(a.recordedAt || ''));
  });
}

export function runTime(run: { createdAt?: string; updatedAt?: string }): number {
  return Date.parse(run.createdAt || run.updatedAt || '') || 0;
}

export function groupRuns(runs: Run[]): RunGroup[] {
  const groupBySha = new Map<string, RunGroup>();
  for (const run of runs) {
    const sha = String(run.headSha || run.head_sha || run.sha || '');
    const group = groupBySha.get(sha) ?? { sha, runs: [], latest: 0 };
    group.runs.push(run);
    group.latest = Math.max(group.latest, runTime(run));
    groupBySha.set(sha, group);
  }
  return [...groupBySha.values()].sort((a, b) => b.latest - a.latest);
}

export function sortRunsByTime(runs: Run[]): Run[] {
  return [...runs].sort((a, b) => runTime(b) - runTime(a));
}

export function visibleCommentsFor(comments: Comment[], showAll: boolean): Comment[] {
  return showAll ? comments : comments.filter(comment => comment.isReview);
}

export function needsFixCommentIds(comments: Comment[]): (string | number)[] {
  return comments.filter(comment => comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix').map(comment => comment.id);
}

export function commentExcerpt(body: unknown, maxLength = 160): string {
  const normalized = String(body || '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}…` : normalized;
}

export async function copyLinkWithNotice(t: Translate, url: unknown, setError: (value: string) => void, setNotice: (value: string) => void): Promise<void> {
  if (!String(url || '').trim()) {
    setError(t('error.copy'));
    return;
  }
  setError('');
  setNotice('');
  if (await copyToClipboard(url)) setNotice(t('msg.copied'));
  else setError(t('error.copy'));
}
