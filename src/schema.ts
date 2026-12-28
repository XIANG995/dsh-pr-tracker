import { z } from 'zod';
import { prRecordSchema } from './shared/contracts.js';
export { configInputSchema } from './shared/contracts.js';

/** Runtime/public aggregate shape. SQLite persists these entities as normalized rows. */
export const prSchema = prRecordSchema;
export const stateSchema = z.looseObject({
  prs: z.array(prSchema).default([]),
  authError: z.string().default(''),
  updatedAt: z.string().default('')
});
export type TrackerState = z.infer<typeof stateSchema>;

export const prRefSchema = z.string().trim().min(1).max(500);
