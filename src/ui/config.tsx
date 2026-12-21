import React, { useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest, EMPTY_SNAPSHOT, errorMessage, mergeSnapshot, type ApiData, type ModelCatalog, type ModelGroup, type PublicConfig, type Snapshot, type Translate } from './api';
import { Banner } from './components';

const installOptions = ['on-demand', 'before-fix', 'never'] as const;

const configSchema = z.object({
  localRepoRoot: z.string(),
  localPathTemplates: z.string(),
  pollIntervalSeconds: z.number().min(10).max(3600),
  autoAnalysis: z.boolean(),
  analysisTimeoutSeconds: z.number().min(30).max(3600),
  analysisModel: z.string(),
  installDependencies: z.enum(installOptions)
});
type ConfigFormValues = z.infer<typeof configSchema>;

const CONFIG_DEFAULTS: ConfigFormValues = {
  localRepoRoot: '',
  localPathTemplates: '',
  pollIntervalSeconds: 60,
  autoAnalysis: true,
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
    autoAnalysis: config?.autoAnalysis !== false,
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
  const { register, handleSubmit, reset, watch } = useForm<ConfigFormValues>({
    resolver: zodResolver(configSchema),
    defaultValues: CONFIG_DEFAULTS
  });
  useEffect(() => {
    if (configQuery.data) reset(toForm(configQuery.data.config));
  }, [configQuery.dataUpdatedAt, reset]);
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
          autoAnalysis: Boolean(values.autoAnalysis),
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
    () => setSaveError(t('error.config'))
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
            <div className="field">
              <label className="checkboxRow">
                <input type="checkbox" {...register('autoAnalysis')} />
                {t('configAutoAnalysis')}
              </label>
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
