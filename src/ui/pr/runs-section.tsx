import React from 'react';
import { formatTime, pipelineLabel, type Run, type Translate } from '../api.js';
import { Badge } from '../components.js';
import type { RunGroup } from './helpers.js';

export function RunsSection({
  t,
  runs,
  runGroups,
  activeGroup,
  shownRuns,
  setSelectedSha
}: {
  t: Translate;
  runs: Run[];
  runGroups: RunGroup[];
  activeGroup: RunGroup | null;
  shownRuns: Run[];
  setSelectedSha: (sha: string) => void;
}) {
  return (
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
  );
}
