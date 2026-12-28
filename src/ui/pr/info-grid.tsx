import React, { type ReactNode } from 'react';
import { formatTime, pipelineLabel, stateLabel, type Analysis, type Pr, type Translate } from '../api.js';
import { ActionButton, Badge } from '../components.js';
import { notifyLine } from './helpers.js';
import { InfoItem } from './shared.js';

export function PrInfoGrid({
  t,
  pr,
  analysis,
  busy,
  configured,
  deleteLocal
}: {
  t: Translate;
  pr: Pr;
  analysis: Analysis;
  busy: string;
  configured: boolean;
  deleteLocal: (kind: 'analysis' | 'fix') => void;
}) {
  const worktreeRow = (kind: 'analysis' | 'fix') => {
    const path = kind === 'analysis' ? pr.analysis?.worktreeDir || '' : pr.fixWorktreeDir || '';
    const branch = kind === 'fix' ? pr.fixBranch || '' : '';
    return (
      <span className="infoPathRow">
        <span className="infoPathText">{path || '—'}</span>
        {path || branch ? (
          <ActionButton className="smallBtn deleteBtn" busy={busy === `delete-local:${kind}`} busyChildren={t('deleting')} disabled={Boolean(busy) || !configured || (kind === 'analysis' && analysis.status === 'running')} onClick={() => deleteLocal(kind)}>
            {t(kind === 'analysis' ? 'deleteAnalysisDir' : 'deleteFixLocal')}
          </ActionButton>
        ) : null}
      </span>
    );
  };
  const fields: [string, ReactNode][] = [
    ['prState', <Badge tone={pr.state}>{stateLabel(t, pr.state)}</Badge>],
    ['pipeline', <Badge tone={pr.pipelineStatus}>{pipelineLabel(t, pr.pipelineStatus)}</Badge>],
    ['mergeable', pr.mergeable ? <Badge tone="success">{t('mergeable')}</Badge> : pr.reviewPending ? <Badge tone="running">{t('aiReviewPending')}</Badge> : '—'],
    ['branch', pr.branch || '—'],
    ['base', pr.base || '—'],
    ['author', pr.author || '—'],
    ['cwd', pr.cwd || '—'],
    ['repoPath', pr.repoPath || '—'],
    ['workspaceDir', pr.workspaceDir || '—'],
    ['analysisWorktree', worktreeRow('analysis')],
    ['fixWorktree', worktreeRow('fix')],
    ['fixBranch', pr.fixBranch || '—'],
    ['fixSession', pr.fixSessionId || '—'],
    ['lastUpdated', formatTime(pr.lastRefreshedAt)],
    ['commentsPulledAt', formatTime(pr.commentsPulledAt)],
    ['notifyPipeline', notifyLine(t, pr.notify?.pipeline)],
    ['notifyReview', notifyLine(t, pr.notify?.review)],
    ['notifyMergeable', notifyLine(t, pr.notify?.mergeable)]
  ];
  return <div className="infoGrid">{fields.map(([label, value]) => <InfoItem key={label} label={t(label)}>{value}</InfoItem>)}</div>;
}
