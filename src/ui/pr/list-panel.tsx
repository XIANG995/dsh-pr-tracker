import React, { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { EMPTY_SNAPSHOT, errorMessage, formatTime, type ModelCatalog, type Snapshot, type Translate } from '../api.js';
import { fallbackT } from '../messages.js';
import { ConfigModal } from '../config.js';
import { PrDetailView } from './detail-panel.js';
import { copyLinkWithNotice, sortPrsByTime } from './helpers.js';
import { useActionRunner, useTrackerMutations, useTrackerStateQuery } from './hooks.js';
import { STATE_KEY } from './keys.js';
import { PrList } from './pr-list.js';
import { TrackerMessages } from './shared.js';

export function TrackerPanel({ t = fallbackT, openSession, loadModelCatalog }: { t?: Translate; openSession?: (id: string) => void; loadModelCatalog?: () => Promise<ModelCatalog> }) {
  const queryClient = useQueryClient();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const runAction = useActionRunner(setBusy, setError, setNotice);
  const stateQuery = useTrackerStateQuery(t);
  const snapshot = stateQuery.data ?? EMPTY_SNAPSHOT;
  useEffect(() => {
    if (stateQuery.error) setError(errorMessage(stateQuery.error));
  }, [stateQuery.error]);
  const { addMutation, refreshMutation, deleteMutation } = useTrackerMutations();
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
  const copyLink = (url: unknown) => copyLinkWithNotice(t, url, setError, setNotice);
  const openConfig = () => setConfigOpen(true);
  const onSaveStart = () => {
    setError('');
    setNotice('');
  };
  const onSaved = async () => {
    setNotice(t('msg.configSaved'));
    await stateQuery.refetch();
  };
  const prs = sortPrsByTime(snapshot.prs);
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
          <PrList t={t} prs={prs} loading={loading} busy={busy} openDetail={openDetail} copyLink={copyLink} deletePr={deletePr} />
        </>
      )}
      {configOpen ? <ConfigModal t={t} loadModelCatalog={loadModelCatalog} onClose={() => setConfigOpen(false)} onSaved={onSaved} onSaveStart={onSaveStart} /> : null}
    </div>
  );
}
