import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  apiRequest,
  copyToClipboard,
  EMPTY_SNAPSHOT,
  errorMessage,
  formatTime,
  mergeSnapshot,
  pipelineLabel,
  stateLabel,
  verdictLabel,
  verdictTone,
  type ApiData,
  type ModelCatalog,
  type Pr,
  type Snapshot,
  type Translate
} from './api';
import { fallbackT } from './messages';
import { Badge, Banner, CommentLocation, Markdown } from './components';
import { ConfigModal } from './config';

const STATE_KEY = ['pr-tracker', 'state'] as const;
const detailKey = (key: string) => ['pr-tracker', 'detail', key] as const;

function useApplySnapshot() {
  const queryClient = useQueryClient();
  return (next: Partial<Snapshot> | null | undefined) => {
    if (!next) return;
    queryClient.setQueryData<Snapshot>(STATE_KEY, old => (old ? mergeSnapshot(old, next) : mergeSnapshot(EMPTY_SNAPSHOT, next)));
  };
}

function useActionRunner(setBusy: (value: string) => void, setError: (value: string) => void, setNotice: (value: string) => void) {
  const applySnapshot = useApplySnapshot();
  return async (label: string, request: () => Promise<ApiData>, onResponse: (data: ApiData) => void | Promise<void>, fallbackError: string) => {
    setBusy(label);
    setError('');
    setNotice('');
    try {
      const data = await request();
      if (data.state) applySnapshot(data.state);
      await onResponse(data);
      if (!data.ok) setError(data.error || fallbackError);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
}

function TrackerMessages({
  t,
  snapshot,
  error,
  notice,
  onOpenConfig,
  onDismiss
}: {
  t: Translate;
  snapshot: Snapshot;
  error: string;
  notice: string;
  onOpenConfig: () => void;
  onDismiss: () => void;
}) {
  return (
    <>
      {snapshot.configured === false ? (
        <Banner kind="warn" role="status">
          <span>{t('configRequired')}</span>
          <button type="button" className="linkBtn" onClick={onOpenConfig}>
            {t('configOpen')}
          </button>
        </Banner>
      ) : null}
      {snapshot.authError ? (
        <Banner kind="warn" role="status">
          {snapshot.authError}
        </Banner>
      ) : null}
      {error ? (
        <Banner kind="error" role="alert">
          <span>{error}</span>
          <button type="button" className="linkBtn" onClick={onDismiss}>
            {t('dismiss')}
          </button>
        </Banner>
      ) : null}
      {notice ? (
        <Banner kind="ok" role="status">
          {notice}
        </Banner>
      ) : null}
    </>
  );
}

function InfoItem({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="infoItem">
      <span className="infoLabel">{label}</span>
      <span className="infoValue">{children}</span>
    </div>
  );
}

function notifyLine(t: Translate, item: { sentAt?: string; error?: string } | undefined): string {
  if (!item) return t('notifyNotSent');
  const parts: string[] = [];
  if (item.sentAt) parts.push(`${t('notifySent')}: ${formatTime(item.sentAt)}`);
  if (item.error) parts.push(`${t('notifyError')}: ${item.error}`);
  return parts.length > 0 ? parts.join(' · ') : t('notifyNotSent');
}

export function TrackerPanel({ t = fallbackT, openSession, loadModelCatalog }: { t?: Translate; openSession?: (id: string) => void; loadModelCatalog?: () => Promise<ModelCatalog> }) {
  const queryClient = useQueryClient();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const runAction = useActionRunner(setBusy, setError, setNotice);
  const stateQuery = useQuery<Snapshot>({
    queryKey: STATE_KEY,
    queryFn: async () => {
      const data = await apiRequest('/state', { method: 'GET' });
      if (!data.ok) throw new Error(data.error || t('error.load'));
      const state = data.state || {};
      return {
        prs: Array.isArray(state.prs) ? state.prs : [],
        authError: state.authError || '',
        updatedAt: state.updatedAt || '',
        configured: typeof state.configured === 'boolean' ? state.configured : null
      };
    },
    refetchInterval: 15000,
    refetchIntervalInBackground: true,
    retry: false,
    refetchOnWindowFocus: false
  });
  const snapshot = stateQuery.data ?? EMPTY_SNAPSHOT;
  useEffect(() => {
    if (stateQuery.error) setError(errorMessage(stateQuery.error));
  }, [stateQuery.error]);
  const addMutation = useMutation({ mutationFn: (input: string) => apiRequest('/add', { method: 'POST', body: JSON.stringify({ input }) }) });
  const refreshMutation = useMutation({ mutationFn: () => apiRequest('/refresh', { method: 'POST', body: JSON.stringify({}) }) });
  const deleteMutation = useMutation({ mutationFn: (key: string) => apiRequest('/delete', { method: 'POST', body: JSON.stringify({ key }) }) });
  const addForm = useForm<{ input: string }>({
    resolver: zodResolver(z.object({ input: z.string().trim().min(1) })),
    defaultValues: { input: '' }
  });
  const configured = snapshot.configured !== false;
  const loading = stateQuery.isPending || (stateQuery.isFetching && snapshot.prs.length === 0);
  const add = addForm.handleSubmit(
    async ({ input }) => {
      if (busy === 'add') return;
      await runAction(
        'add',
        () => addMutation.mutateAsync(input.trim()),
        async data => {
          if (!data.ok) return;
          addForm.reset({ input: '' });
          setNotice(data.existing ? t('msg.exists') : t('msg.added'));
          if (data.warning) setError(data.warning);
          await stateQuery.refetch();
        },
        t('error.add')
      );
    },
    () => setError(t('error.addEmpty'))
  );
  const openDetail = (key: string) => {
    setSelectedKey(key);
    setError('');
    setNotice('');
    setBusy('');
  };
  const backToList = () => {
    setSelectedKey(null);
    setError('');
    setNotice('');
    setBusy('');
    void stateQuery.refetch();
  };
  const refresh = () =>
    runAction(
      'refresh',
      () => refreshMutation.mutateAsync(),
      async data => {
        if (data.ok) setNotice(t('msg.refreshed'));
        await stateQuery.refetch();
      },
      t('error.refresh')
    );
  const deletePr = async (key: string) => {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('deleteConfirm'))) return;
    await runAction(
      `delete:${key}`,
      () => deleteMutation.mutateAsync(key),
      data => {
        if (!data.ok) return;
        queryClient.setQueryData<Snapshot>(STATE_KEY, old => (old ? { ...old, prs: old.prs.filter(pr => pr.key !== key) } : old));
        if (selectedKey === key) setSelectedKey(null);
        setNotice(t('msg.deleted'));
      },
      t('error.delete')
    );
  };
  const copyLink = async (url: unknown) => {
    if (!String(url || '').trim()) {
      setError(t('error.copy'));
      return;
    }
    setError('');
    setNotice('');
    if (await copyToClipboard(url)) setNotice(t('msg.copied'));
    else setError(t('error.copy'));
  };
  const openConfig = () => setConfigOpen(true);
  const onSaveStart = () => {
    setError('');
    setNotice('');
  };
  const onSaved = async () => {
    setNotice(t('msg.configSaved'));
    await stateQuery.refetch();
  };
  const prs = [...snapshot.prs].sort((a, b) => {
    const ta = Date.parse(a.createdAt || a.recordedAt || '') || 0;
    const tb = Date.parse(b.createdAt || b.recordedAt || '') || 0;
    if (tb !== ta) return tb - ta;
    return String(b.recordedAt || '').localeCompare(String(a.recordedAt || ''));
  });
  return (
    <div className="dsh-pr-tracker">
      {selectedKey ? (
        <PrDetailView
          t={t}
          selectedKey={selectedKey}
          onBack={backToList}
          configured={configured}
          snapshot={snapshot}
          onOpenConfig={openConfig}
          openSession={openSession}
          busy={busy}
          setBusy={setBusy}
          error={error}
          setError={setError}
          notice={notice}
          setNotice={setNotice}
        />
      ) : (
        <>
          <div className="header">
            <div>
              <h1>{t('title')}</h1>
              <div className="subtitle">{t('subtitle')}</div>
            </div>
            <div className="headerActions">
              <span className="meta">{`${t('lastUpdated')}: ${snapshot.updatedAt ? formatTime(snapshot.updatedAt) : t('never')}`}</span>
              <button type="button" className="btn" onClick={openConfig}>
                {t('config')}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy === 'refresh' || !configured}
                onClick={() => {
                  void refresh();
                }}
              >
                {busy === 'refresh' ? t('refreshing') : t('refresh')}
              </button>
            </div>
          </div>
          <form className="addForm" onSubmit={add}>
            <input type="text" className="input" placeholder={t('addPlaceholder')} aria-label={t('addPr')} disabled={!configured} {...addForm.register('input')} />
            <button type="submit" className="btn" disabled={busy === 'add' || !configured}>
              {busy === 'add' ? t('adding') : t('addPr')}
            </button>
          </form>
          <TrackerMessages t={t} snapshot={snapshot} error={error} notice={notice} onOpenConfig={openConfig} onDismiss={() => setError('')} />
          {loading && prs.length === 0 ? (
            <div className="empty">{t('loading')}</div>
          ) : prs.length === 0 ? (
            <div className="empty">{t('empty')}</div>
          ) : (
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
          )}
        </>
      )}
      {configOpen ? <ConfigModal t={t} loadModelCatalog={loadModelCatalog} onClose={() => setConfigOpen(false)} onSaved={onSaved} onSaveStart={onSaveStart} /> : null}
    </div>
  );
}

function PrDetailView({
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
  const detailQuery = useQuery<Pr>({
    queryKey: detailKeyValue,
    queryFn: async () => {
      const data = await apiRequest(`/pr?key=${encodeURIComponent(selectedKey)}`, { method: 'GET' });
      if (!data.ok || !data.pr) throw new Error(data.error || t('error.loadDetail'));
      return data.pr;
    },
    enabled: Boolean(selectedKey),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchIntervalInBackground: true,
    refetchInterval: query => (query.state.data?.analysis?.status === 'running' ? 3000 : false)
  });
  const d = detailQuery.data ?? null;
  const detailLoading = detailQuery.isPending;
  useEffect(() => {
    if (detailQuery.error && !detailQuery.data) setError(errorMessage(detailQuery.error));
  }, [detailQuery.error, detailQuery.data]);
  useEffect(() => {
    if (!d || clearedNewCount.current) return;
    clearedNewCount.current = true;
    queryClient.setQueryData<Snapshot>(STATE_KEY, old => (old ? { ...old, prs: old.prs.map(pr => (pr.key === selectedKey ? { ...pr, newCount: 0 } : pr)) } : old));
  }, [d]);
  const setDetail = (pr: Pr) => queryClient.setQueryData<Pr>(detailKeyValue, pr);
  const refreshMutation = useMutation({ mutationFn: () => apiRequest('/refresh', { method: 'POST', body: JSON.stringify({ key: selectedKey }) }) });
  const pullMutation = useMutation({ mutationFn: () => apiRequest('/pull', { method: 'POST', body: JSON.stringify({ key: selectedKey }) }) });
  const decisionMutation = useMutation({
    mutationFn: (vars: { commentId: string | number; decision: string }) =>
      apiRequest('/decision', { method: 'POST', body: JSON.stringify({ key: selectedKey, commentId: vars.commentId, decision: vars.decision }) })
  });
  const analyzeMutation = useMutation({ mutationFn: () => apiRequest('/analyze', { method: 'POST', body: JSON.stringify({ key: selectedKey }) }) });
  const fixMutation = useMutation({
    mutationFn: (commentIds: (string | number)[]) => apiRequest('/fix', { method: 'POST', body: JSON.stringify({ key: selectedKey, commentIds }) })
  });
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
    const ids = (d?.comments || []).filter(comment => comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix').map(comment => comment.id);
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
  const copyLink = async (url: unknown) => {
    if (!String(url || '').trim()) {
      setError(t('error.copy'));
      return;
    }
    setError('');
    setNotice('');
    if (await copyToClipboard(url)) setNotice(t('msg.copied'));
    else setError(t('error.copy'));
  };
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
  const visibleComments = showAll ? comments : comments.filter(comment => comment.isReview);
  const fixCount = comments.filter(comment => comment.isAi && comment.isReview && !comment.resolved && comment.decision === 'needs-fix').length;
  const runs = d?.runs || [];
  const runTime = (run: { createdAt?: string; updatedAt?: string }) => Date.parse(run.createdAt || run.updatedAt || '') || 0;
  const groupBySha = new Map<string, { sha: string; runs: NonNullable<Pr['runs']>; latest: number }>();
  for (const run of runs) {
    const sha = String(run.headSha || run.head_sha || run.sha || '');
    const group = groupBySha.get(sha) ?? { sha, runs: [], latest: 0 };
    group.runs.push(run);
    group.latest = Math.max(group.latest, runTime(run));
    groupBySha.set(sha, group);
  }
  const runGroups = [...groupBySha.values()].sort((a, b) => b.latest - a.latest);
  const activeGroup = runGroups.find(group => group.sha === selectedSha) || runGroups[0] || null;
  const shownRuns = activeGroup ? [...(activeGroup.runs || [])].sort((a, b) => runTime(b) - runTime(a)) : [];
  const analysis = d?.analysis || {};
  const analysisItems = new Map((analysis.items || []).map(item => [String(item.commentId), item]));
  const analysisComments = comments.filter(comment => comment.isReview);

  const analysisSection = (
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
          {analysis.worktreeDir && analysis.sourceCommit && d?.headSha && analysis.sourceCommit !== d.headSha ? <Badge tone="running">{t('analysisWorktreeStale')}</Badge> : null}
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
      {analysis.worktreeDir || analysis.sourceCommit || d?.workspaceDir ? (
        <div className="muted">
          {[
            d?.workspaceDir ? `${t('workspaceDir')}: ${d.workspaceDir}` : '',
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
              </tr>
            </thead>
            <tbody>
              {analysisComments.map(comment => {
                const item = analysisItems.get(String(comment.id));
                const verdict = comment.resolved ? 'resolved' : item ? item.verdict : 'pending';
                const body = String(comment.body || '')
                  .replace(/\s+/g, ' ')
                  .trim();
                const excerpt = body.length > 160 ? `${body.slice(0, 160)}…` : body;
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
                      <Badge tone={verdictTone(verdict)}>{verdictLabel(t, verdict)}</Badge>
                      {comment.manualDecision ? <span className="meta manualNote">manual</span> : null}
                    </td>
                    <td>
                      {comment.resolved ? (
                        <span className="meta">{t('resolved')}</span>
                      ) : item ? (
                        <>
                          {item.reason ? (
                            <div className="analysisReason">
                              <Markdown text={item.reason} className="md-inline" />
                            </div>
                          ) : null}
                          {item.suggestion ? <Markdown text={item.suggestion} className="md-inline md-suggestion" /> : null}
                        </>
                      ) : (
                        <span className="meta">{analysis.status === 'running' ? t('analyzing') : t('analysisPending')}</span>
                      )}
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
          <div className="infoGrid">
            <InfoItem label={t('prState')}>
              <Badge tone={d.state}>{stateLabel(t, d.state)}</Badge>
            </InfoItem>
            <InfoItem label={t('pipeline')}>
              <Badge tone={d.pipelineStatus}>{pipelineLabel(t, d.pipelineStatus)}</Badge>
            </InfoItem>
            <InfoItem label={t('mergeable')}>
              {d.mergeable ? (
                <Badge tone="success">{t('mergeable')}</Badge>
              ) : d.reviewPending ? (
                <Badge tone="running">{t('aiReviewPending')}</Badge>
              ) : (
                '—'
              )}
            </InfoItem>
            <InfoItem label={t('branch')}>{d.branch || '—'}</InfoItem>
            <InfoItem label={t('base')}>{d.base || '—'}</InfoItem>
            <InfoItem label={t('author')}>{d.author || '—'}</InfoItem>
            <InfoItem label={t('cwd')}>{d.cwd || '—'}</InfoItem>
            <InfoItem label={t('repoPath')}>{d.repoPath || '—'}</InfoItem>
            <InfoItem label={t('workspaceDir')}>{d.workspaceDir || '—'}</InfoItem>
            <InfoItem label={t('analysisWorktree')}>
              <span className="infoPathRow">
                <span className="infoPathText">{(d.analysis && d.analysis.worktreeDir) || '—'}</span>
                {d.analysis?.worktreeDir ? (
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
                <span className="infoPathText">{d.fixWorktreeDir || '—'}</span>
                {d.fixWorktreeDir || d.fixBranch ? (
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
            <InfoItem label={t('fixBranch')}>{d.fixBranch || '—'}</InfoItem>
            <InfoItem label={t('fixSession')}>{d.fixSessionId || '—'}</InfoItem>
            <InfoItem label={t('lastUpdated')}>{formatTime(d.lastRefreshedAt)}</InfoItem>
            <InfoItem label={t('commentsPulledAt')}>{formatTime(d.commentsPulledAt)}</InfoItem>
            <InfoItem label={t('notifyPipeline')}>{notifyLine(t, d.notify && d.notify.pipeline)}</InfoItem>
            <InfoItem label={t('notifyReview')}>{notifyLine(t, d.notify && d.notify.review)}</InfoItem>
            <InfoItem label={t('notifyMergeable')}>{notifyLine(t, d.notify && d.notify.mergeable)}</InfoItem>
          </div>
          {d.error ? <Banner kind="error">{d.error}</Banner> : null}
          {d.pipeline && d.pipeline.error ? <Banner kind="warn">{d.pipeline.error}</Banner> : null}
          {d.commentsError ? <Banner kind="warn">{d.commentsError}</Banner> : null}
          {d.fixDirty ? <Banner kind="warn">{t('fixWorktreeDirty')}</Banner> : null}
          {d.fixStale ? <Banner kind="warn">{t('fixWorktreeStale')}</Banner> : null}
          {d.cleanupWarning ? <Banner kind="warn">{d.cleanupWarning}</Banner> : null}
          <section className="section">
            <div className="sectionHead">
              <h2>{`${t('pipelineRuns')} (${shownRuns.length}${runGroups.length > 1 ? `/${runs.length}` : ''})`}</h2>
              {runGroups.length > 0 ? (
                <select className="runSelect" value={activeGroup ? activeGroup.sha : ''} onChange={event => setSelectedSha(event.target.value)} aria-label={t('selectSha')}>
                  {runGroups.map((group, index) => (
                    <option key={group.sha || `unknown-${index}`} value={group.sha}>
                      {group.sha ? group.sha.slice(0, 8) : t('unknownSha')}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            {runs.length === 0 ? (
              <div className="muted">{t('noRuns')}</div>
            ) : (
              shownRuns.map(run => (
                <div key={run.id || `${run.name}-${run.createdAt}`} className="run">
                  <div className="runInfo">
                    {run.url ? (
                      <a className="runName runLink" href={run.url} target="_blank" rel="noreferrer" title={t('openRun')}>
                        {run.name || `#${run.id}`}
                      </a>
                    ) : (
                      <div className="runName">{run.name || `#${run.id}`}</div>
                    )}
                    <div className="meta">{[run.runNumber ? `#${run.runNumber}` : run.id ? `#${run.id}` : '', run.event, run.branch, formatTime(run.createdAt)].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="runState">
                    <Badge tone={run.status}>{pipelineLabel(t, run.status)}</Badge>
                  </div>
                </div>
              ))
            )}
          </section>
          {analysisSection}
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
        </>
      )}
    </>
  );
}
