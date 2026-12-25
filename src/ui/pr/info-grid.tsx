import React from 'react';
import { formatTime, pipelineLabel, stateLabel, type Analysis, type Pr, type Translate } from '../api.js';
import { Badge } from '../components.js';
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
  return (
    <div className="infoGrid">
      <InfoItem label={t('prState')}>
        <Badge tone={pr.state}>{stateLabel(t, pr.state)}</Badge>
      </InfoItem>
      <InfoItem label={t('pipeline')}>
        <Badge tone={pr.pipelineStatus}>{pipelineLabel(t, pr.pipelineStatus)}</Badge>
      </InfoItem>
      <InfoItem label={t('mergeable')}>
        {pr.mergeable ? (
          <Badge tone="success">{t('mergeable')}</Badge>
        ) : pr.reviewPending ? (
          <Badge tone="running">{t('aiReviewPending')}</Badge>
        ) : (
          '—'
        )}
      </InfoItem>
      <InfoItem label={t('branch')}>{pr.branch || '—'}</InfoItem>
      <InfoItem label={t('base')}>{pr.base || '—'}</InfoItem>
      <InfoItem label={t('author')}>{pr.author || '—'}</InfoItem>
      <InfoItem label={t('cwd')}>{pr.cwd || '—'}</InfoItem>
      <InfoItem label={t('repoPath')}>{pr.repoPath || '—'}</InfoItem>
      <InfoItem label={t('workspaceDir')}>{pr.workspaceDir || '—'}</InfoItem>
      <InfoItem label={t('analysisWorktree')}>
        <span className="infoPathRow">
          <span className="infoPathText">{(pr.analysis && pr.analysis.worktreeDir) || '—'}</span>
          {pr.analysis?.worktreeDir ? (
            <button
              type="button"
              className="smallBtn deleteBtn"
              disabled={Boolean(busy) || analysis.status === 'running' || !configured}
              onClick={() => {
                void deleteLocal('analysis');
              }}
            >
              {busy === 'delete-local:analysis' ? t('deletingLocal') : t('deleteAnalysisDir')}
            </button>
          ) : null}
        </span>
      </InfoItem>
      <InfoItem label={t('fixWorktree')}>
        <span className="infoPathRow">
          <span className="infoPathText">{pr.fixWorktreeDir || '—'}</span>
          {pr.fixWorktreeDir || pr.fixBranch ? (
            <button
              type="button"
              className="smallBtn deleteBtn"
              disabled={Boolean(busy) || !configured}
              onClick={() => {
                void deleteLocal('fix');
              }}
            >
              {busy === 'delete-local:fix' ? t('deletingLocal') : t('deleteFixLocal')}
            </button>
          ) : null}
        </span>
      </InfoItem>
      <InfoItem label={t('fixBranch')}>{pr.fixBranch || '—'}</InfoItem>
      <InfoItem label={t('fixSession')}>{pr.fixSessionId || '—'}</InfoItem>
      <InfoItem label={t('lastUpdated')}>{formatTime(pr.lastRefreshedAt)}</InfoItem>
      <InfoItem label={t('commentsPulledAt')}>{formatTime(pr.commentsPulledAt)}</InfoItem>
      <InfoItem label={t('notifyPipeline')}>{notifyLine(t, pr.notify && pr.notify.pipeline)}</InfoItem>
      <InfoItem label={t('notifyReview')}>{notifyLine(t, pr.notify && pr.notify.review)}</InfoItem>
      <InfoItem label={t('notifyMergeable')}>{notifyLine(t, pr.notify && pr.notify.mergeable)}</InfoItem>
    </div>
  );
}
