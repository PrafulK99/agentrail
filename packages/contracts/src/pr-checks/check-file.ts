import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';
import { prCheckEntryProblemSchema } from './closed-values.js';

/**
 * The check file, `agentrail.yml` at a repository's root: the checks the
 * company lists, each an Agentrail workflow, an agent
 * and a number of runs. `runs` has no upper bound (decided 2026-11-16, H12).
 */
export const prCheckFileSchema = z.strictObject({
  checks: z
    .array(
      z.strictObject({
        workflow: z.string().min(1),
        agent: z.string().min(1),
        runs: z.number().int().positive(),
      }),
    )
    .min(1),
});
export type PrCheckFile = z.infer<typeof prCheckFileSchema>;

/**
 * One entry of the file as a check that tests stored it (database design
 * 2, `pr_checks.entries`): the file's values, what they resolved to, the
 * entry's test once started, and why it did not resolve.
 */
export const prCheckEntrySchema = z.strictObject({
  workflow: z.string().min(1),
  agent: z.string().min(1),
  runs: z.number().int().positive(),
  workflowId: canonicalUuidSchema.nullable(),
  scenarioVersionId: canonicalUuidSchema.nullable(),
  agentModelId: canonicalUuidSchema.nullable(),
  testId: canonicalUuidSchema.nullable(),
  problem: prCheckEntryProblemSchema.nullable(),
});
export type PrCheckEntry = z.infer<typeof prCheckEntrySchema>;

export const prCheckEntriesSchema = z.array(prCheckEntrySchema);
export type PrCheckEntries = z.infer<typeof prCheckEntriesSchema>;
