import React, { useEffect, useState, type ReactNode } from 'react';
import { parseTime } from '@internationalized/date';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateInput, DateSegment, TimeField } from 'react-aria-components';
import { z } from 'zod';
import { apiRequest, EMPTY_SNAPSHOT, errorMessage, mergeSnapshot, type ApiData, type ModelCatalog, type ModelGroup, type PublicConfig, type Snapshot, type Translate } from './api';
import { Banner } from './components';

const installOptions = ['on-demand', 'before-fix', 'never'] as const;
const pollWindowTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const pollWindowTimeSchema = z.string().regex(pollWindowTimePattern, 'configPollWindowFormat');

const configSchema = z
  .object({
    localRepoRoot: z.string(),
    localPathTemplates: z.string(),
    pollIntervalSeconds: z.number().min(10).max(3600),
    pollWindowStart: pollWindowTimeSchema,
    pollWindowEnd: pollWindowTimeSchema,
    autoAnalysis: z.boolean(),
    deleteFixBranchOnMerge: z.boolean(),
    analysisTimeoutSeconds: z.number().min(30).max(3600),
    analysisModel: z.string(),
    installDependencies: z.enum(installOptions)
  })
  .refine(values => values.pollWindowStart !== values.pollWindowEnd, { path: ['pollWindowEnd'], message: 'configPollWindowSame' });
type ConfigFormValues = z.infer<typeof configSchema>;

const CONFIG_DEFAULTS: ConfigFormValues = {
  localRepoRoot: '',
  localPathTemplates: '',
  pollIntervalSeconds: 60,
  pollWindowStart: '08:00',
  pollWindowEnd: '23:59',
  autoAnalysis: true,
  deleteFixBranchOnMerge: true,
  analysisTimeoutSeconds: 600,
  analysisModel: '',
  installDependencies: 'on-demand'
};

function toForm(config: PublicConfig | undefined): ConfigFormValues {
  const model = config?.analysisModel;
  const selectedModel = model && typeof model === 'object' ? (model.provider && model.model ? `${model.provider}/${model.model}` : '') : typeof model === 'string' ? model : '';
  return {
    localRepoRoot: String(config?.localRepoRoot || ''),
    localPathTemplates: Array.isArray(config?.localPathTemplates) ? config.localPathTemplates.join('\n') : '',
    pollIntervalSeconds: Number(config?.pollIntervalSeconds ?? 60),
    pollWindowStart: String(config?.pollWindowStart || '08:00'),
    pollWindowEnd: String(config?.pollWindowEnd || '23:59'),
    autoAnalysis: config?.autoAnalysis !== false,
    deleteFixBranchOnMerge: config?.deleteFixBranchOnMerge !== false,
    analysisTimeoutSeconds: Number(config?.analysisTimeoutSeconds ?? 600),
    analysisModel: selectedModel,
    installDependencies: installOptions.find(option => option === config?.installDependencies) ?? 'on-demand'
  };
}

function modelGroups(catalog: ModelCatalog | undefined): ModelGroup[] {
  return Array.isArray(catalog?.groups) ? catalog.groups.filter(group => group && Array.isArray(group.models)) : [];
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label className="fieldLabel">{label}</label>
      {children}
      {hint ? <span className="fieldHint">{hint}</span> : null}
    </div>
  );
}

function TimeInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <TimeField
      aria-label={label}
      className="timeField"
      value={pollWindowTimePattern.test(value) ? parseTime(value) : null}
      onChange={next => onChange(next ? next.toString().slice(0, 5) : '')}
      hourCycle={24}
      granularity="minute"
      shouldForceLeadingZeros
    >
      <DateInput className="input configInput timeInput">{segment => <DateSegment segment={segment} className={segment.type === 'literal' ? 'timeLiteral' : 'timeSegment'} />}</DateInput>
    </TimeField>
  );
}

export function ConfigModal({
  t,
  loadModelCatalog,
  onClose,
  onSaved,
  onSaveStart
}: {
  t: Translate;
  loadModelCatalog?: () => Promise<ModelCatalog>;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onSaveStart: () => void;
}) {
  const queryClient = useQueryClient();
  const [saveError, setSaveError] = useState('');
  const configQuery = useQuery<ApiData>({
    queryKey: ['pr-tracker', 'config'],
    queryFn: async () => {
      const data = await apiRequest('/config', { method: 'GET' });
      if (!data.ok) throw new Error(data.error || t('error.configLoad'));
      return data;
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false
  });
  const modelsQuery = useQuery<ModelCatalog>({
    queryKey: ['pr-tracker', 'models'],
    queryFn: async () => {
      if (typeof loadModelCatalog !== 'function') throw new Error(t('configModelLoadError'));
      return await loadModelCatalog();
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false
  });
  const { control, register, handleSubmit, reset, watch } = useForm<ConfigFormValues>({
    resolver: zodResolver(configSchema),
    defaultValues: CONFIG_DEFAULTS
  });
  useEffect(() => {
    if (configQuery.data) reset(toForm(configQuery.data.config));
  }, [configQuery.data, configQuery.dataUpdatedAt, reset]);
  const saveMutation = useMutation({
    mutationFn: (values: ConfigFormValues) =>
      apiRequest('/config', {
        method: 'POST',
        body: JSON.stringify({
          localRepoRoot: values.localRepoRoot.trim(),
          localPathTemplates: values.localPathTemplates
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean),
          pollIntervalSeconds: values.pollIntervalSeconds,
          pollWindowStart: values.pollWindowStart,
          pollWindowEnd: values.pollWindowEnd,
          autoAnalysis: Boolean(values.autoAnalysis),
          deleteFixBranchOnMerge: Boolean(values.deleteFixBranchOnMerge),
          analysisTimeoutSeconds: values.analysisTimeoutSeconds,
          analysisModel: String(values.analysisModel || '').trim() || null,
          installDependencies: String(values.installDependencies || 'on-demand')
        })
      })
  });
  const loading = configQuery.isPending || modelsQuery.isPending;
  const busy = saveMutation.isPending;
  const configError = saveError || (configQuery.isError ? errorMessage(configQuery.error) : '');
  const modelsError = modelsQuery.isError ? errorMessage(modelsQuery.error) : '';
  const groups = modelGroups(modelsQuery.data);
  const selectedModel = watch('analysisModel') || '';
  const known = new Set<string>();
  const modelOptions = groups.map(group => {
    const groupId = String(group.id || '');
    const options = (group.models || []).flatMap(model => {
      const modelId = String(model?.id ?? '');
      if (!groupId || !modelId) return [];
      const value = `${groupId}/${modelId}`;
      known.add(value);
      return [<option key={value} value={value}>{`${model.name || modelId} (${group.name || groupId})`}</option>];
    });
    return options.length > 0 ? (
      <optgroup key={groupId} label={String(group.name || groupId)}>
        {options}
      </optgroup>
    ) : null;
  });
  if (selectedModel && !known.has(selectedModel)) {
    modelOptions.push(<option key={`current:${selectedModel}`} value={selectedModel}>{`${selectedModel} (${t('configAnalysisModelCurrent')})`}</option>);
  }
  const save = handleSubmit(
    async values => {
      if (busy || loading) return;
      onSaveStart();
      setSaveError('');
      try {
        const data = await saveMutation.mutateAsync(values);
        if (data.state) queryClient.setQueryData<Snapshot>(['pr-tracker', 'state'], old => (old ? mergeSnapshot(old, data.state) : mergeSnapshot(EMPTY_SNAPSHOT, data.state)));
        if (data.ok) {
          onClose();
          await onSaved();
        } else setSaveError(data.error || t('error.config'));
      } catch (err) {
        setSaveError(errorMessage(err));
      }
    },
    errors => {
      const message = errors.pollWindowStart?.message || errors.pollWindowEnd?.message;
      setSaveError(t(message?.startsWith('configPollWindow') ? message : 'error.config'));
    }
  );
  return (
    <div className="modalOverlay" role="dialog" aria-modal="true" aria-label={t('configTitle')}>
      <div className="modal">
        <div className="modalHead">
          <h2>{t('configTitle')}</h2>
          <button
            type="button"
            className="linkBtn"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            {t('dismiss')}
          </button>
        </div>
        <div className="modalBody">
          {loading ? (
            <div className="muted">{t('configLoading')}</div>
          ) : (
            <>
              <Field label={t('configLocalRoot')} hint={t('configLocalRootHint')}>
                <input type="text" className="input configInput" aria-label={t('configLocalRoot')} {...register('localRepoRoot')} />
              </Field>
              <Field label={t('configTemplates')} hint={t('configTemplatesHint')}>
                <textarea rows={3} className="textarea" aria-label={t('configTemplates')} {...register('localPathTemplates')} />
              </Field>
              <Field label={t('configPoll')} hint={t('configPollHint')}>
                <input type="number" min={10} max={3600} className="input configInput" aria-label={t('configPoll')} {...register('pollIntervalSeconds', { valueAsNumber: true })} />
              </Field>
              <Field label={t('configPollWindow')} hint={t('configPollWindowHint')}>
                <div className="timeRange">
                  <span className="timeRangeLabel" aria-hidden="true">
                    {t('configPollWindowStart')}
                  </span>
                  <Controller control={control} name="pollWindowStart" render={({ field }) => <TimeInput label={t('configPollWindowStart')} value={field.value} onChange={field.onChange} />} />
                  <span className="timeRangeLabel" aria-hidden="true">
                    –
                  </span>
                  <span className="timeRangeLabel" aria-hidden="true">
                    {t('configPollWindowEnd')}
                  </span>
                  <Controller control={control} name="pollWindowEnd" render={({ field }) => <TimeInput label={t('configPollWindowEnd')} value={field.value} onChange={field.onChange} />} />
                </div>
              </Field>
              <div className="field">
                <label className="checkboxRow">
                  <input type="checkbox" {...register('autoAnalysis')} />
                  {t('configAutoAnalysis')}
                </label>
              </div>
              <div className="field">
                <label className="checkboxRow">
                  <input type="checkbox" {...register('deleteFixBranchOnMerge')} />
                  {t('configDeleteFixBranchOnMerge')}
                </label>
                <span className="fieldHint">{t('configDeleteFixBranchOnMergeHint')}</span>
              </div>
              <Field label={t('configAnalysisTimeout')}>
                <input type="number" min={30} max={3600} className="input configInput" aria-label={t('configAnalysisTimeout')} {...register('analysisTimeoutSeconds', { valueAsNumber: true })} />
              </Field>
              <Field label={t('configAnalysisModel')} hint={modelsError ? `${t('configModelLoadError')}: ${modelsError}` : t('configAnalysisModelHint')}>
                <select className="input configInput" aria-label={t('configAnalysisModel')} {...register('analysisModel')}>
                  <option value="">{t('configAnalysisModelDefault')}</option>
                  {modelOptions}
                </select>
              </Field>
              <Field label={t('configInstallDependencies')} hint={t('configInstallDependenciesHint')}>
                <select className="input configInput" aria-label={t('configInstallDependencies')} {...register('installDependencies')}>
                  {installOptions.map(value => (
                    <option key={value} value={value}>
                      {t(`install.${value}`)}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          {configError ? (
            <Banner kind="error" role="alert">
              {configError}
            </Banner>
          ) : null}
        </div>
        <div className="modalActions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {t('configCancel')}
          </button>
          <button
            type="button"
            className="btnPrimary"
            disabled={busy || loading}
            onClick={() => {
              void save();
            }}
          >
            {busy ? t('configSaving') : t('configSave')}
          </button>
        </div>
      </div>
    </div>
  );
}
