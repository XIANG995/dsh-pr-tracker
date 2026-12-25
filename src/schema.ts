import { z } from 'zod';

/** SQLite stores one validated JSON document; nested business fields stay open for forward compatibility. */
export const prSchema = z.looseObject({ key: z.string().min(1) });
export const stateSchema = z.looseObject({
  prs: z.array(prSchema).default([]),
  authError: z.string().default(''),
  updatedAt: z.string().default('')
});
export type TrackerState = z.infer<typeof stateSchema>;

export const prRefSchema = z.string().trim().min(1).max(500);
const pollWindowTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '轮询时间格式必须为 HH:mm');
export const configInputSchema = z
  .looseObject({
    localRepoRoot: z.string().optional(),
    localPathTemplates: z.union([z.array(z.string()), z.string()]).optional(),
    pollIntervalSeconds: z.coerce.number().int().min(10).max(3600).optional(),
    pollWindowStart: pollWindowTimeSchema.optional(),
    pollWindowEnd: pollWindowTimeSchema.optional(),
    autoAnalysis: z.boolean().optional(),
    deleteFixBranchOnMerge: z.boolean().optional(),
    analysisTimeoutSeconds: z.coerce.number().int().min(30).max(3600).optional(),
    installDependencies: z.enum(['never', 'on-demand', 'before-fix']).optional()
  })
  .refine(config => !config.pollWindowStart || !config.pollWindowEnd || config.pollWindowStart !== config.pollWindowEnd, {
    path: ['pollWindowEnd'],
    message: '轮询开始时间和结束时间不能相同'
  });
