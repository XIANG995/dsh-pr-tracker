import { z } from 'zod';

/**
 * Public contracts shared by the server and the React client.
 *
 * These schemas describe the JSON boundary of the plugin. They deliberately use
 * loose objects so additive fields from newer servers do not break older
 * clients, while the fields the UI actually consumes stay typed.
 */
const idSchema = z.union([z.string(), z.number()]);
const timestampSchema = z.string();

export const commentSchema = z.looseObject({
  id: idSchema,
  author: z.string().optional(),
  body: z.string().optional(),
  path: z.string().optional(),
  // Review locations are display text from GitCode: numeric lines, ranges and
  // diff-side prefixes such as "L42" are all valid.
  line: z.union([z.number(), z.string()]).nullable().optional(),
  createdAt: timestampSchema.optional(),
  url: z.string().optional(),
  type: z.string().optional(),
  resolved: z.boolean().optional(),
  severity: z.string().optional(),
  suggestion: z.string().optional(),
  isAi: z.boolean().optional(),
  isReview: z.boolean().optional(),
  decision: z.string().optional(),
  manualDecision: z.boolean().optional(),
  isNew: z.boolean().optional(),
  fileUrl: z.string().optional(),
  diffPosition: z.any().optional()
});
export type Comment = z.infer<typeof commentSchema>;

export const runSchema = z.looseObject({
  id: idSchema.optional(),
  runNumber: idSchema.optional(),
  name: z.string().optional(),
  status: z.string().optional(),
  url: z.string().optional(),
  createdAt: timestampSchema.optional(),
  updatedAt: timestampSchema.optional(),
  event: z.string().optional(),
  branch: z.string().optional(),
  headSha: z.string().optional(),
  head_sha: z.string().optional(),
  sha: z.string().optional()
});
export type Run = z.infer<typeof runSchema>;

export const analysisItemSchema = z.looseObject({
  commentId: idSchema.optional(),
  verdict: z.string().optional(),
  reason: z.string().optional(),
  suggestion: z.string().optional()
});
export type AnalysisItem = z.infer<typeof analysisItemSchema>;

export const agentSuggestionSchema = z.looseObject({
  commentId: idSchema.optional(),
  verdict: z.string().optional(),
  reason: z.string().optional(),
  suggestion: z.string().optional(),
  resolved: z.boolean().optional(),
  updatedAt: timestampSchema.optional()
});
export type AgentSuggestion = z.infer<typeof agentSuggestionSchema>;

export const analysisSchema = z.looseObject({
  status: z.string().optional(),
  fingerprint: z.string().optional(),
  summary: z.string().optional(),
  items: z.array(analysisItemSchema).optional(),
  suggestions: z.array(agentSuggestionSchema).optional(),
  sessionId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  finishedAt: timestampSchema.optional(),
  error: z.string().optional(),
  worktreeDir: z.string().optional(),
  sourceCommit: z.string().optional(),
  usedLatest: z.boolean().optional(),
  stale: z.boolean().optional(),
  autoAnalyzed: z.boolean().optional()
});
export type Analysis = z.infer<typeof analysisSchema>;

export const notifyPartSchema = z.looseObject({
  fingerprint: z.string().optional(),
  sentAt: timestampSchema.optional(),
  messageId: z.string().optional(),
  chatId: z.string().optional(),
  lastAttemptAt: timestampSchema.optional(),
  error: z.string().optional()
});
export type NotifyPart = z.infer<typeof notifyPartSchema>;

export const notifySchema = z.looseObject({
  pipeline: notifyPartSchema.optional(),
  review: notifyPartSchema.optional(),
  mergeable: notifyPartSchema.optional()
});
export type Notify = z.infer<typeof notifySchema>;

export const fixSchema = z.looseObject({
  worktreeDir: z.string().optional(),
  branch: z.string().optional(),
  sourceBranch: z.string().optional(),
  sourceRepo: z.string().optional(),
  remote: z.string().optional(),
  baseCommit: z.string().optional(),
  branchBase: z.string().optional(),
  sessionId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  installMode: z.string().optional(),
  installCommand: z.string().optional(),
  installError: z.string().optional(),
  stale: z.boolean().optional(),
  dirty: z.boolean().optional(),
  reusedWorktree: z.boolean().optional(),
  usedLatest: z.boolean().optional()
});
export type Fix = z.infer<typeof fixSchema>;

export const pipelineSchema = z.looseObject({
  status: z.string().optional(),
  updatedAt: timestampSchema.optional(),
  error: z.string().optional(),
  runs: z.array(runSchema).optional()
});

/** Summary row returned inside `state.prs`. */
export const prSummarySchema = z.looseObject({
  key: z.string().min(1),
  repo: z.string().optional(),
  owner: z.string().optional(),
  repoName: z.string().optional(),
  number: idSchema.optional(),
  url: z.string().optional(),
  title: z.string().optional(),
  state: z.string().optional(),
  branch: z.string().optional(),
  base: z.string().optional(),
  author: z.string().optional(),
  headSha: z.string().optional(),
  headRepo: z.string().optional(),
  headOwner: z.string().optional(),
  headRepoUrl: z.string().optional(),
  cwd: z.string().optional(),
  repoPath: z.string().optional(),
  workspaceDir: z.string().optional(),
  createdAt: timestampSchema.optional(),
  recordedAt: timestampSchema.optional(),
  lastRefreshedAt: timestampSchema.optional(),
  error: z.string().optional(),
  pipelineStatus: z.string().optional(),
  pipelineUpdatedAt: timestampSchema.optional(),
  pipelineError: z.string().optional(),
  runCount: z.number().optional(),
  aiCount: z.number().optional(),
  needsFixCount: z.number().optional(),
  mergeable: z.boolean().optional(),
  reviewPending: z.boolean().optional(),
  newCount: z.number().optional(),
  commentCount: z.number().optional(),
  commentsPulledAt: timestampSchema.optional(),
  commentsError: z.string().optional(),
  analysisStatus: z.string().optional(),
  analysisSummary: z.string().optional(),
  analysisError: z.string().optional(),
  analysisStartedAt: timestampSchema.optional(),
  analysisFinishedAt: timestampSchema.optional(),
  analysisItemCount: z.number().optional(),
  analysisStale: z.boolean().optional(),
  analysisWorktreeDir: z.string().optional(),
  analysisSourceCommit: z.string().optional(),
  analysisUsedLatest: z.boolean().optional(),
  fixWorktreeDir: z.string().optional(),
  fixBranch: z.string().optional(),
  fixSessionId: z.string().optional(),
  fixDirty: z.boolean().optional(),
  fixStale: z.boolean().optional(),
  cleanupWarning: z.string().optional(),
  notify: notifySchema.optional(),
  analysis: analysisSchema.optional(),
  pipeline: pipelineSchema.optional(),
  fix: fixSchema.optional()
});
export type PrSummary = z.infer<typeof prSummarySchema>;

/** Detail response, including the full comment, pipeline and analysis data. */
export const prDetailSchema = prSummarySchema.extend({
  comments: z.array(commentSchema).optional(),
  runs: z.array(runSchema).optional()
});
export type PrDetail = z.infer<typeof prDetailSchema>;
/** Compatibility name used by UI components. */
export type Pr = PrDetail;

export const publicConfigSchema = z.looseObject({
  localRepoRoot: z.string().optional(),
  localPathTemplates: z.array(z.string()).optional(),
  pollIntervalSeconds: z.number().optional(),
  pollWindowStart: z.string().optional(),
  pollWindowEnd: z.string().optional(),
  autoAnalysis: z.boolean().optional(),
  deleteFixBranchOnMerge: z.boolean().optional(),
  analysisTimeoutSeconds: z.number().optional(),
  analysisModel: z.union([z.looseObject({ provider: z.string(), model: z.string() }), z.string()]).nullable().optional(),
  installDependencies: z.string().optional()
});
export type PublicConfig = z.infer<typeof publicConfigSchema>;

export const snapshotSchema = z.looseObject({
  prs: z.array(prSummarySchema),
  authError: z.string(),
  updatedAt: timestampSchema,
  configured: z.boolean().nullable(),
  pollIntervalSeconds: z.number().optional(),
  config: publicConfigSchema.optional(),
  discovery: z
    .looseObject({
      repos: z.array(z.string()),
      errors: z.array(z.string()),
      updatedAt: timestampSchema
    })
    .optional()
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const modelGroupSchema = z.looseObject({
  id: idSchema.optional(),
  name: z.string().optional(),
  models: z.array(z.looseObject({ id: idSchema.optional(), name: z.string().optional() })).optional()
});
export type ModelGroup = z.infer<typeof modelGroupSchema>;

export const modelCatalogSchema = z.looseObject({ groups: z.array(modelGroupSchema).optional() });
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;

/** Every route returns JSON with optional `ok`; successful payloads add the fields below. */
export const apiResponseSchema = z.looseObject({
  ok: z.boolean().optional(),
  error: z.string().optional(),
  state: snapshotSchema.optional().nullable(),
  pr: prDetailSchema.optional().nullable(),
  warning: z.string().optional(),
  existing: z.boolean().optional(),
  sessionId: z.string().optional(),
  reusedSession: z.boolean().optional(),
  workspaceDir: z.string().optional(),
  fix: fixSchema.optional(),
  config: publicConfigSchema.optional(),
  prs: z.array(prSummarySchema).optional(),
  removedWorktree: z.boolean().optional(),
  removedBranch: z.boolean().optional(),
  changedFiles: z.number().optional(),
  extraCommits: z.number().optional(),
  branch: z.string().optional(),
  requiresConfirmation: z.boolean().optional(),
  warnings: z.array(z.string()).optional()
});
export type ApiData = z.infer<typeof apiResponseSchema>;

/** Validated config write input. Cross-field and filesystem checks stay at the route. */
export const configInputSchema = z
  .looseObject({
    localRepoRoot: z.string().optional(),
    localPathTemplates: z.union([z.array(z.string()), z.string()]).optional(),
    pollIntervalSeconds: z.coerce.number().int().min(10).max(3600).optional(),
    pollWindowStart: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '轮询时间格式必须为 HH:mm').optional(),
    pollWindowEnd: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '轮询时间格式必须为 HH:mm').optional(),
    autoAnalysis: z.boolean().optional(),
    deleteFixBranchOnMerge: z.boolean().optional(),
    analysisTimeoutSeconds: z.coerce.number().int().min(30).max(3600).optional(),
    installDependencies: z.enum(['never', 'on-demand', 'before-fix']).optional()
  })
  .refine(config => !config.pollWindowStart || !config.pollWindowEnd || config.pollWindowStart !== config.pollWindowEnd, {
    path: ['pollWindowEnd'],
    message: '轮询开始时间和结束时间不能相同'
  });
export type ConfigInput = z.infer<typeof configInputSchema>;

/** Loose durable record; nested business fields are tightened as they are consumed. */
export const prRecordSchema = z.looseObject({ key: z.string().min(1) });
export type PrRecord = z.infer<typeof prRecordSchema>;
