import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiRequest, errorMessage, formatTime, type Pr, type Snapshot, type Translate } from '../api.js';
import { Banner } from '../components.js';
import { AnalysisSection } from './analysis-section.js';
import { copyLinkWithNotice, groupRuns, needsFixCommentIds, sortRunsByTime, visibleCommentsFor } from './helpers.js';
import { useActionRunner, useDetailMutations, useDetailQuery } from './hooks.js';
import { PrInfoGrid } from './info-grid.js';
import { detailKey, STATE_KEY } from './keys.js';
import { ReviewsSection } from './reviews-section.js';
import { RunsSection } from './runs-section.js';
import { TrackerMessages } from './shared.js';

export function PrDetailView({
  t,
  selectedKey,
  onBack,
  configured,
  snapshot,
  onOpenConfig,
  openSession,
  busy,
  setBusy,
  error,
  setError,
  notice,
  setNotice
}: {
  t: Translate;
  selectedKey: string;
  onBack: () => void;
  configured: boolean;
  snapshot: Snapshot;
  onOpenConfig: () => void;
  openSession?: (id: string) => void;
  busy: string;
  setBusy: (value: string) => void;
  error: string;
  setError: (value: string) => void;
  notice: string;
  setNotice: (value: string) => void;
}) {
  const queryClient = useQueryClient();
  const runAction = useActionRunner(setBusy, setError, setNotice);
  const [showAll, setShowAll] = useState(false);
  const [selectedSha, setSelectedSha] = useState('');
  const clearedNewCount = useRef(false);
  const detailKeyValue = detailKey(selectedKey);
  const detailQuery = useDetailQuery(t, selectedKey);
  const d = detailQuery.data ?? null;
  const detailLoading = detailQuery.isPending;
  useEffect(() => {
    if (detailQuery.error && !detailQuery.data) setError(errorMessage(detailQuery.error));
  }, [detailQuery.error, detailQuery.data, setError]);
  useEffect(() => {
    if (!d || clearedNewCount.current) return;
    clearedNewCount.current = true;
    queryClient.setQueryData<Snapshot>(STATE_KEY, old => (old ? { ...old, prs: old.prs.map(pr => (pr.key === selectedKey ? { ...pr, newCount: 0 } : pr)) } : old));
  }, [d, queryClient, selectedKey]);
  const setDetail = (pr: Pr) => queryClient.setQueryData<Pr>(detailKeyValue, pr);
  const { refreshMutation, pullMutation, decisionMutation, analyzeMutation, fixMutation } = useDetailMutations(selectedKey);
  const refresh = () =>
    runAction(
      'refresh-one',
      () => refreshMutation.mutateAsync(),
      data => {
        if (!data.ok) return;
        if (data.pr) setDetail(data.pr);
        if (data.warning) setError(data.warning);
        setNotice(t('msg.refreshed'));
      },
      t('error.refresh')
    );
  const pull = () =>
    runAction(
      'pull',
      () => pullMutation.mutateAsync(),
      data => {
        if (data.pr) setDetail(data.pr);
        if (data.ok) setNotice(t('msg.pulled'));
      },
      t('error.pull')
    );
  const decide = (commentId: string | number, decision: string) =>
    runAction(
      'decision',
      () => decisionMutation.mutateAsync({ commentId, decision }),
      data => {
        if (data.ok && data.pr) setDetail(data.pr);
      },
      t('error.loadDetail')
    );
  const analyze = () =>
    runAction(
      'analyze',
      () => analyzeMutation.mutateAsync(),
      data => {
        if (data.pr) setDetail(data.pr);
        if (data.ok) setNotice(t('msg.analyzed'));
      },
      t('error.analyze')
    );
  const startFix = () => {
    const ids = needsFixCommentIds(d?.comments || []);
    if (ids.length === 0) {
      setError(t('noNeedsFix'));
      return;
    }
    return runAction(
      'fix',
      () => fixMutation.mutateAsync(ids),
      data => {
        if (data.ok) {
          setNotice(t('msg.sessionCreated'));
          if (data.sessionId && typeof openSession === 'function') openSession(data.sessionId);
        } else if (data.sessionId) setNotice(`${t('msg.sessionCreated')} ${data.sessionId}`);
      },
      t('error.fix')
    );
  };
  const copyLink = (url: unknown) => copyLinkWithNotice(t, url, setError, setNotice);
  const deleteLocal = (kind: 'analysis' | 'fix') => {
    if (!d) return;
    const path = kind === 'analysis' ? d.analysis?.worktreeDir || '' : d.fixWorktreeDir || '',
      branch = kind === 'fix' ? d.fixBranch || '' : '';
    if (!path && !branch) return;
    const confirmText = [
      kind === 'analysis' ? t('deleteAnalysisConfirm') : t('deleteFixLocalConfirm'),
      path ? `${kind === 'analysis' ? t('analysisWorktree') : t('fixWorktree')}: ${path}` : '',
      branch ? `${t('fixBranch')}: ${branch}` : ''
    ]
      .filter(Boolean)
      .join('\n');
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(confirmText)) return;
    const request = (force: boolean) => apiRequest('/delete-local', { method: 'POST', body: JSON.stringify({ key: selectedKey, kind, force }) });
    return runAction(
      `delete-local:${kind}`,
      async () => {
        let data = await request(false);
        if (data.requiresConfirmation) {
          const risks = [
            t('deleteLocalRisk'),
            Number(data.changedFiles) > 0 ? `${t('deleteLocalChangedFiles')}: ${Number(data.changedFiles)}` : '',
            Number(data.extraCommits) > 0 ? `${t('deleteLocalExtraCommits')}: ${Number(data.extraCommits)}` : '',
            path ? `${kind === 'analysis' ? t('analysisWorktree') : t('fixWorktree')}: ${path}` : '',
            branch ? `${t('fixBranch')}: ${branch}` : ''
          ]
            .filter(Boolean)
            .join('\n');
          if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(risks)) return { ok: true, cancelled: true };
          data = await request(true);
        }
        return data;
      },
      data => {
        if (data.pr) setDetail(data.pr);
        if (data.ok && !data.cancelled) setNotice(t('msg.localDeleted'));
      },
      t('error.deleteLocal')
    );
  };
  const comments = (d && d.comments) || [];
  const visibleComments = visibleCommentsFor(comments, showAll);
  const fixCount = needsFixCommentIds(comments).length;
  const runs = d?.runs || [];
  const runGroups = groupRuns(runs);
  const activeGroup = runGroups.find(group => group.sha === selectedSha) || runGroups[0] || null;
  const shownRuns = activeGroup ? sortRunsByTime(activeGroup.runs || []) : [];
  const analysis = d?.analysis || {};
  return (
    <>
      <div className="header">
        <div className="detailHeaderMain">
          <button type="button" className="btn backBtn" onClick={onBack}>{`← ${t('back')}`}</button>
          <div className="detailTitle">
            <div>
              <span className="detailNumber">{d ? `${d.repo} #${d.number}` : selectedKey}</span>
              {d && d.title ? <span>{d.title}</span> : null}
            </div>
            {d && d.url ? (
              <div className="detailUrl">
                <a className="link detailLink" href={d.url} target="_blank" rel="noreferrer">
                  {d.url}
                </a>
              </div>
            ) : null}
          </div>
        </div>
        <div className="headerActions">
          <span className="meta">{`${t('lastUpdated')}: ${formatTime(d && d.lastRefreshedAt)}`}</span>
        </div>
      </div>
      <TrackerMessages t={t} snapshot={snapshot} error={error} notice={notice} onOpenConfig={onOpenConfig} onDismiss={() => setError('')} />
      {!d ? (
        <div className="empty">{detailLoading ? t('loading') : t('emptyDetail')}</div>
      ) : (
        <>
          <div className="pageActions">
            <button
              type="button"
              className="btn"
              disabled={Boolean(busy) || !configured}
              onClick={() => {
                void refresh();
              }}
            >
              {busy === 'refresh-one' ? t('refreshing') : t('refresh')}
            </button>
            <button
              type="button"
              className="btn"
              disabled={Boolean(busy) || !configured}
              onClick={() => {
                void pull();
              }}
            >
              {busy === 'pull' ? t('pullBusy') : t('pull')}
            </button>
            <button
              type="button"
              className="btnPrimary"
              disabled={Boolean(busy) || fixCount === 0 || !configured}
              onClick={() => {
                void startFix();
              }}
            >
              {busy === 'fix' ? t('fixBusy') : `${t('fix')} (${fixCount})`}
            </button>
            {d.url ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void copyLink(d.url);
                }}
              >
                {t('copyLink')}
              </button>
            ) : null}
          </div>
          <PrInfoGrid t={t} pr={d} analysis={analysis} busy={busy} configured={configured} deleteLocal={deleteLocal} />
          {d.error ? <Banner kind="error">{d.error}</Banner> : null}
          {d.pipeline && d.pipeline.error ? <Banner kind="warn">{d.pipeline.error}</Banner> : null}
          {d.commentsError ? <Banner kind="warn">{d.commentsError}</Banner> : null}
          {d.fixDirty ? <Banner kind="warn">{t('fixWorktreeDirty')}</Banner> : null}
          {d.fixStale ? <Banner kind="warn">{t('fixWorktreeStale')}</Banner> : null}
          {d.cleanupWarning ? <Banner kind="warn">{d.cleanupWarning}</Banner> : null}
          <RunsSection t={t} runs={runs} runGroups={runGroups} activeGroup={activeGroup} shownRuns={shownRuns} setSelectedSha={setSelectedSha} />
          <AnalysisSection t={t} pr={d} analysis={analysis} busy={busy} configured={configured} analyze={analyze} />
          <ReviewsSection t={t} comments={comments} visibleComments={visibleComments} showAll={showAll} setShowAll={setShowAll} busy={busy} configured={configured} decide={decide} />
        </>
      )}
    </>
  );
}
