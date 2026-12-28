import React, { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EMPTY_SNAPSHOT, errorMessage, formatTime, type ModelCatalog, type Snapshot, type Translate } from '../api.js';
import { fallbackT } from '../messages.js';
import { ConfigModal } from '../config.js';
import { ActionButton } from '../components.js';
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
  const [input, setInput] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const runAction = useActionRunner(setBusy, setError, setNotice);
  const stateQuery = useTrackerStateQuery(t);
  const snapshot = stateQuery.data ?? EMPTY_SNAPSHOT;
  useEffect(() => {
    if (stateQuery.error) setError(errorMessage(stateQuery.error));
  }, [stateQuery.error]);
  const { addMutation, refreshMutation, deleteMutation } = useTrackerMutations();
  const configured = snapshot.configured !== false;
  const loading = stateQuery.isPending || (stateQuery.isFetching && snapshot.prs.length === 0);
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = input.trim();
    if (!value) return setError(t('error.addEmpty'));
    if (busy === 'add') return;
    await runAction(
      'add',
      () => addMutation.mutateAsync(value),
      async data => {
        if (!data.ok) return;
        setInput('');
        setNotice(data.existing ? t('msg.exists') : t('msg.added'));
        if (data.warning) setError(data.warning);
        await stateQuery.refetch();
      },
      t('error.add')
    );
  };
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
              <ActionButton className="btn" busy={busy === 'refresh'} busyChildren={t('refreshing')} disabled={busy === 'refresh' || !configured} onClick={() => void refresh()}>
                {t('refresh')}
              </ActionButton>
            </div>
          </div>
          <form className="addForm" onSubmit={add}>
            <input type="text" className="input" value={input} onChange={event => setInput(event.target.value)} placeholder={t('addPlaceholder')} aria-label={t('addPr')} disabled={!configured} />
            <ActionButton type="submit" className="btn" busy={busy === 'add'} busyChildren={t('adding')} disabled={busy === 'add' || !configured}>
              {t('addPr')}
            </ActionButton>
          </form>
          <TrackerMessages t={t} snapshot={snapshot} error={error} notice={notice} onOpenConfig={openConfig} onDismiss={() => setError('')} />
          <PrList t={t} prs={prs} loading={loading} busy={busy} openDetail={openDetail} copyLink={copyLink} deletePr={deletePr} />
        </>
      )}
      {configOpen ? <ConfigModal t={t} loadModelCatalog={loadModelCatalog} onClose={() => setConfigOpen(false)} onSaved={onSaved} onSaveStart={onSaveStart} /> : null}
    </div>
  );
}
