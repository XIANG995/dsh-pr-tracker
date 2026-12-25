import React from 'react';
import { formatTime, type Comment, type Translate } from '../api.js';
import { Badge, CommentLocation, Markdown } from '../components.js';

export function ReviewsSection({
  t,
  comments,
  visibleComments,
  showAll,
  setShowAll,
  busy,
  configured,
  decide
}: {
  t: Translate;
  comments: Comment[];
  visibleComments: Comment[];
  showAll: boolean;
  setShowAll: (showAll: boolean) => void;
  busy: string;
  configured: boolean;
  decide: (commentId: string | number, decision: string) => void;
}) {
  return (
    <section className="section">
      <div className="sectionHead">
        <h2>{`${t('reviews')} (${visibleComments.length}/${comments.length})`}</h2>
        <label className="checkLabel">
          <input type="checkbox" checked={showAll} onChange={event => setShowAll(event.target.checked)} />
          {t('allComments')}
        </label>
      </div>
      {visibleComments.length === 0 ? (
        <div className="muted">{t('noComments')}</div>
      ) : (
        visibleComments.map(comment => (
          <div key={comment.id} className="card">
            <div className="cardHead">
              <Badge tone={comment.isAi ? 'ai' : 'neutral'}>{comment.isAi ? t('comment.ai') : t('comment.comment')}</Badge>
              {comment.resolved ? (
                <Badge tone="resolved">{t('resolved')}</Badge>
              ) : comment.isAi ? (
                <Badge tone={comment.decision === 'needs-fix' ? 'needs' : 'neutral'}>{t(`decision.${comment.decision === 'needs-fix' ? 'needs-fix' : 'ignored'}`)}</Badge>
              ) : null}
              {comment.isNew ? <Badge tone="new">{t('newComments')}</Badge> : null}
              <span className="meta">{comment.author || '—'}</span>
              {comment.createdAt ? <span className="meta">{formatTime(comment.createdAt)}</span> : null}
              <CommentLocation comment={comment} t={t} />
            </div>
            <Markdown text={comment.body || '—'} className="md-body" />
            {comment.url ? (
              <a className="link" href={comment.url} target="_blank" rel="noreferrer">
                {t('openLink')}
              </a>
            ) : null}
            {comment.isAi && comment.isReview && !comment.resolved ? (
              <div className="cardActions">
                <button
                  type="button"
                  className={comment.decision === 'needs-fix' ? 'smallBtn smallBtnActive' : 'smallBtn'}
                  disabled={Boolean(busy) || !configured}
                  onClick={() => {
                    void decide(comment.id, 'needs-fix');
                  }}
                >
                  {t('markNeedsFix')}
                </button>
                <button
                  type="button"
                  className={comment.decision === 'ignored' ? 'smallBtn smallBtnActive' : 'smallBtn'}
                  disabled={Boolean(busy) || !configured}
                  onClick={() => {
                    void decide(comment.id, 'ignored');
                  }}
                >
                  {t('markIgnored')}
                </button>
              </div>
            ) : null}
          </div>
        ))
      )}
    </section>
  );
}
