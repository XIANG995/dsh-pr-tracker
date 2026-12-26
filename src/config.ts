import { z } from 'zod';
import { normalizePathTemplates, DEFAULT_POLL_WINDOW_START, DEFAULT_POLL_WINDOW_END, normalizePollWindowTime } from './core.js';
import { asRecord, clampNumber, toBoolean } from './shared/util.js';
import type { Pr } from './types.js';
export type { Pr } from './types.js';

export const INSTALL_MODES = ['on-demand', 'before-fix', 'never'] as const;
export type InstallMode = (typeof INSTALL_MODES)[number];

// Inputs are normalised at the boundary; everything below works on the validated shapes.
const stringField = z.preprocess(value => (typeof value === 'string' ? value : ''), z.string());
const trimmedStringField = z.preprocess(value => (typeof value === 'string' ? value.trim() : ''), z.string());
const boolField = z.preprocess(toBoolean, z.boolean());
const numberField = z.preprocess(value => Number(value), z.number());
const templateListField = z.preprocess(value => {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  return list.map(item => String(item ?? '').trim()).filter(Boolean);
}, z.array(z.string()));
const modelField = z.preprocess(normalizeAnalysisModel, z.object({ provider: z.string(), model: z.string() }).nullable());
const installField = z.preprocess(normalizeInstallDependencies, z.enum(INSTALL_MODES));
const runtimeConfigSchema = z.object({
  localRepoRoot: z.preprocess(value => String(value ?? '').trim(), z.string()),
  localPathTemplates: z.preprocess(normalizePathTemplates, z.array(z.string())),
  pollIntervalSeconds: z.preprocess(value => clampNumber(value, 60, 10, 3600), z.number()),
  pollWindowStart: z.preprocess(value => normalizePollWindowTime(value, DEFAULT_POLL_WINDOW_START), z.string()),
  pollWindowEnd: z.preprocess(value => normalizePollWindowTime(value, DEFAULT_POLL_WINDOW_END), z.string()),
  autoAnalysis: boolField,
  deleteFixBranchOnMerge: boolField,
  analysisTimeoutSeconds: z.preprocess(value => clampNumber(value, 600, 30, 3600), z.number()),
  analysisModel: modelField,
  installDependencies: installField
}).refine(cfg => cfg.pollWindowStart !== cfg.pollWindowEnd, { path: ['pollWindowEnd'], message: '轮询开始时间和结束时间不能相同' });
export type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;
const notifyItemSchema = z.object({ fingerprint: stringField, sentAt: stringField, messageId: stringField, chatId: stringField, error: stringField, lastAttemptAt: stringField });
const notifyValueSchema = z.preprocess(value => asRecord(value), notifyItemSchema);
const notifySchema = z.preprocess(value => asRecord(value), z.object({ pipeline: notifyValueSchema, review: notifyValueSchema, mergeable: notifyValueSchema }));
export type NotifyState = z.infer<typeof notifySchema>;
const feishuConfigSchema = z
  .object({
    enabled: z.preprocess(value => value === true, z.boolean()),
    recipient: trimmedStringField,
    userId: z.preprocess(value => (typeof value === 'string' ? value.trim() : null), z.string().nullable()),
    identity: z.preprocess(value => (value === 'user' ? 'user' : 'bot'), z.enum(['user', 'bot'])),
    notifyPipeline: z.preprocess(value => value !== false, z.boolean()),
    notifyReview: z.preprocess(value => value !== false, z.boolean()),
    notifyMergeable: z.preprocess(value => value !== false, z.boolean()),
    maxItems: z.preprocess(value => clampNumber(value, 5, 1, 20), z.number()),
    larkCliPath: trimmedStringField,
    timeoutMs: z.preprocess(value => clampNumber(value, 30000, 3000, 120000), z.number())
  })
  .transform(cfg => ({
    ...cfg,
    recipient: cfg.recipient || 'current-user',
    userId: cfg.userId !== null ? cfg.userId : /^ou_/.test(cfg.recipient) ? cfg.recipient : ''
  }));
export type FeishuConfig = z.infer<typeof feishuConfigSchema>;

export function normalizeAnalysisModel(raw: unknown): { provider: string; model: string } | null {
  if (typeof raw === 'string') {
    const text = raw.trim(),
      slash = text.indexOf('/');
    return slash > 0 && slash < text.length - 1 ? { provider: text.slice(0, slash), model: text.slice(slash + 1) } : null;
  }
  const source = asRecord(raw);
  const provider = typeof source.provider === 'string' ? source.provider.trim() : '',
    model = typeof source.model === 'string' ? source.model.trim() : '';
  return provider && model ? { provider, model } : null;
}
function normalizeInstallDependencies(raw: unknown): InstallMode {
  const value = String(raw ?? '').trim();
  return (INSTALL_MODES as readonly string[]).includes(value) ? (value as InstallMode) : 'on-demand';
}
export function normalizeRuntimeConfig(raw: unknown, base?: unknown): RuntimeConfig {
  return runtimeConfigSchema.parse({ ...asRecord(base), ...asRecord(raw) });
}
export const normalizeFeishuConfig = (raw: unknown): FeishuConfig => feishuConfigSchema.parse(asRecord(raw));
export const normalizeNotify = (raw: unknown): NotifyState => notifySchema.parse(raw);
export function emptyAnalysis(): Pr {
  return { status: 'idle', fingerprint: '', summary: '', items: [], suggestions: [], sessionId: '', startedAt: '', finishedAt: '', error: '', worktreeDir: '', sourceCommit: '', usedLatest: false, autoAnalyzed: false };
}
export const emptyPipeline = (): Pr => ({ runs: [], status: 'none', updatedAt: '', error: '' });

export function normalizeFix(raw: unknown): Pr {
  const source = asRecord(raw),
    fix: Pr = {};
  for (const key of ['worktreeDir', 'branch', 'sourceBranch', 'sourceRepo', 'remote', 'baseCommit', 'branchBase', 'sessionId', 'startedAt', 'installMode', 'installCommand', 'installError'])
    fix[key] = String(source[key] || '');
  for (const key of ['stale', 'dirty', 'reusedWorktree', 'usedLatest']) fix[key] = source[key] === true;
  return fix;
}

export function createPrRecord(base: Pr, overrides: Pr, now: string): Pr {
  return {
    lastRefreshedAt: '',
    error: '',
    pipeline: emptyPipeline(),
    pipelineHint: '',
    comments: [],
    commentsPulledAt: '',
    commentsError: '',
    notify: normalizeNotify(null),
    fix: normalizeFix(null),
    analysis: emptyAnalysis(),
    recordedAt: now,
    ...base,
    ...overrides
  };
}
