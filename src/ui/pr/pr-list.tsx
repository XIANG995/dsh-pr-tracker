import React from 'react';
import { formatTime, pipelineLabel, stateLabel, type Pr, type Translate } from '../api.js';
import { Badge } from '../components.js';

export function PrList({
  t,
  prs,
  loading,
  busy,
  openDetail,
  copyLink,
  deletePr
}: {
  t: Translate;
  prs: Pr[];
  loading: boolean;
  busy: string;
  openDetail: (key: string) => void;
  copyLink: (url: unknown) => Promise<void>;
  deletePr: (key: string) => Promise<void>;
}) {
  if (loading && prs.length === 0) return <div className="empty">{t('loading')}</div>;
  if (prs.length === 0) return <div className="empty">{t('empty')}</div>;
  return (
    <div className="list dsh-pr-tracker-list">
      {prs.map(pr => (
        <div key={pr.key} className="row">
          <button type="button" className="rowOpen" onClick={() => openDetail(pr.key)}>
            <div className="rowMain">
              <div className="rowTop">
                <span className="repo">{pr.repo}</span>
                <span className="prnum">{`#${pr.number}`}</span>
                <span className="title">{pr.title || ''}</span>
              </div>
              <div className="rowMeta">
                <span>{`${t('branch')}: ${pr.branch || '—'} → ${pr.base || '—'}`}</span>
                {pr.author ? <span>{`${t('author')}: ${pr.author}`}</span> : null}
                <span>{`${t('aiComments')}: ${pr.aiCount || 0}`}</span>
                {pr.commentsPulledAt ? <span>{`${t('commentsPulledAt')}: ${formatTime(pr.commentsPulledAt)}`}</span> : null}
              </div>
            </div>
            <div className="badges">
              <Badge tone={pr.state}>{stateLabel(t, pr.state)}</Badge>
              <Badge tone={pr.pipelineStatus}>{`${t('pipelineShort')} ${pipelineLabel(t, pr.pipelineStatus)}`}</Badge>
              {pr.mergeable ? (
                <Badge tone="success">{t('mergeable')}</Badge>
              ) : pr.reviewPending ? (
                <Badge tone="running">{t('aiReviewPending')}</Badge>
              ) : null}
              {pr.needsFixCount && pr.needsFixCount > 0 ? <Badge tone="needs">{`${t('needsFix')} ${pr.needsFixCount}`}</Badge> : null}
              {pr.newCount && pr.newCount > 0 ? <Badge tone="new">{`+${pr.newCount} ${t('newComments')}`}</Badge> : null}
              {pr.analysisStatus === 'running' ? <Badge tone="running">{t('analyzing')}</Badge> : null}
              {pr.cleanupWarning ? <Badge tone="running">{t('worktreeNeedsCleanup')}</Badge> : null}
              {pr.notify && ((pr.notify.pipeline && pr.notify.pipeline.error) || (pr.notify.review && pr.notify.review.error)) ? <Badge tone="failed">{t('notifyError')}</Badge> : null}
              {pr.error ? <Badge tone="failed">{t('stateError')}</Badge> : null}
            </div>
          </button>
          <button
            type="button"
            className="smallBtn"
            disabled={!pr.url}
            onClick={() => {
              void copyLink(pr.url);
            }}
          >
            {t('copyLink')}
          </button>
          <button
            type="button"
            className="smallBtn deleteBtn"
            disabled={busy === `delete:${pr.key}`}
            onClick={() => {
              void deletePr(pr.key);
            }}
          >
            {busy === `delete:${pr.key}` ? t('deleting') : t('delete')}
          </button>
        </div>
      ))}
    </div>
  );
}
