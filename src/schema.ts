import { z } from 'zod';
import { configInputSchema, prRecordSchema } from './shared/contracts.js';

/** SQLite stores one validated JSON document; its envelope stays deliberately forward compatible. */
export const prSchema = prRecordSchema;
export const stateSchema = z.looseObject({
  prs: z.array(prSchema).default([]),
  authError: z.string().default(''),
  updatedAt: z.string().default('')
});
export type TrackerState = z.infer<typeof stateSchema>;

export const prRefSchema = z.string().trim().min(1).max(500);
export { configInputSchema };
