import React, { type ReactNode } from 'react';
import type { Snapshot, Translate } from '../api.js';
import { Banner } from '../components.js';

export function TrackerMessages({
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

export function InfoItem({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="infoItem">
      <span className="infoLabel">{label}</span>
      <span className="infoValue">{children}</span>
    </div>
  );
}
