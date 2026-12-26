import React from 'react';
import { formatTime, verdictLabel, verdictTone, type Analysis, type Pr, type Translate } from '../api.js';
import { Badge, Banner, CommentLocation, Markdown } from '../components.js';
import { commentExcerpt } from './helpers.js';

export function AnalysisSection({
  t,
  pr,
  analysis,
  busy,
  configured,
  analyze
}: {
  t: Translate;
  pr: Pr;
  analysis: Analysis;
  busy: string;
  configured: boolean;
  analyze: () => void;
}) {
  const analysisItems = new Map((analysis.items || []).map(item => [String(item.commentId), item]));
  const analysisSuggestions = new Map((analysis.suggestions || []).map(item => [String(item.commentId), item]));
  const analysisComments = (pr.comments || []).filter(comment => comment.isReview);
  return (
    <section className="section">
      <div className="sectionHead">
        <div className="analysisTitleRow">
          <h2>{t('analysis')}</h2>
          {analysis.status === 'running' ? (
            <Badge tone="running">{t('analyzing')}</Badge>
          ) : analysis.status === 'error' ? (
            <Badge tone="failed">{t('analysisError')}</Badge>
          ) : analysis.status === 'done' ? null : (
            <Badge tone="neutral">{t('analysisIdle')}</Badge>
          )}
          {analysis.status === 'done' && analysis.stale ? <Badge tone="running">{t('analysisStale')}</Badge> : null}
          {analysis.usedLatest ? <Badge tone="resolved">{t('analysisUsedLatest')}</Badge> : null}
          {analysis.worktreeDir && analysis.sourceCommit && pr.headSha && analysis.sourceCommit !== pr.headSha ? (
            <Badge tone="running">{t('analysisWorktreeStale')}</Badge>
          ) : null}
        </div>
        <div className="analysisHeadActions">
          {analysis.finishedAt ? <span className="meta">{`${t('analyzeFinished')}: ${formatTime(analysis.finishedAt)}`}</span> : null}
          <button
            type="button"
            className="btn"
            disabled={Boolean(busy) || analysis.status === 'running' || !configured}
            onClick={() => {
              void analyze();
            }}
          >
            {busy === 'analyze' ? t('analyzeBusy') : t('analyze')}
          </button>
        </div>
      </div>
      <div className="muted">{t('analysisNote')}</div>
      {analysis.worktreeDir || analysis.sourceCommit || pr.workspaceDir ? (
        <div className="muted">
          {[
            pr.workspaceDir ? `${t('workspaceDir')}: ${pr.workspaceDir}` : '',
            analysis.worktreeDir ? `${t('analysisWorktree')}: ${analysis.worktreeDir}` : '',
            analysis.sourceCommit ? `${t('sourceCommit')}: ${analysis.sourceCommit}` : ''
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : null}
      {analysis.summary ? (
        <div className="analysisSummary">
          <Markdown text={analysis.summary} />
        </div>
      ) : null}
      {analysis.error ? <Banner kind="error">{analysis.error}</Banner> : null}
      {analysis.status === 'done' && analysis.stale ? <Banner kind="warn">{t('analysisStale')}</Banner> : null}
      {analysisComments.length === 0 ? (
        <div className="muted">{t('analysisEmpty')}</div>
      ) : (
        <div className="analysisWrap">
          <table className="analysisTable">
            <thead>
              <tr>
                <th>{t('table.comment')}</th>
                <th>{t('table.position')}</th>
                <th>{t('table.verdict')}</th>
                <th>{t('table.reason')}</th>
                <th>{t('table.resolved')}</th>
              </tr>
            </thead>
            <tbody>
              {analysisComments.map(comment => {
                const suggestion = analysisSuggestions.get(String(comment.id));
                // Durable suggestions survive a new analysis run and are updated only
                // for comments the agent actually returned. They are the display source;
                // analysis.items remains the snapshot of the latest completed run.
                const item = suggestion ?? analysisItems.get(String(comment.id));
                const resolved = suggestion ? Boolean(suggestion.resolved) : Boolean(comment.resolved);
                const excerpt = commentExcerpt(comment.body);
                return (
                  <tr key={comment.id}>
                    <td>
                      <div className="meta">{comment.author || '—'}</div>
                      <div>{excerpt || '—'}</div>
                      {comment.url ? (
                        <a className="link" href={comment.url} target="_blank" rel="noreferrer">
                          {t('openLink')}
                        </a>
                      ) : null}
                    </td>
                    <td>
                      <CommentLocation comment={comment} t={t} fallback="—" />
                    </td>
                    <td>
                      {item ? (
                        <Badge tone={verdictTone(item.verdict)}>{verdictLabel(t, item.verdict)}</Badge>
                      ) : (
                        <span className="meta">--</span>
                      )}
                      {comment.manualDecision ? <span className="meta manualNote">manual</span> : null}
                    </td>
                    <td>
                      {item ? (
                        <>
                          {item.reason ? (
                            <div className="analysisReason">
                              <Markdown text={item.reason} className="md-inline" />
                            </div>
                          ) : null}
                          {item.suggestion ? <Markdown text={item.suggestion} className="md-inline md-suggestion" /> : null}
                        </>
                      ) : (
                        <span className="meta">--</span>
                      )}
                    </td>
                    <td>
                      <Badge tone={resolved ? 'resolved' : 'neutral'}>{resolved ? t('resolved') : t('unresolved')}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
