import { z } from 'zod';

import {
  canonicalUuidSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
} from '../auth-tenancy/common.js';
import { simulationSurfaceSchema } from '../simulations/closed-values.js';
import { partStateSchema } from '../simulations/record.js';
import {
  ATTEMPT_RECORD_PARTS,
  attemptFoundSchema,
  attemptStepSchema,
  brandAttemptKindSchema,
} from './attempts.js';

/**
 * The operators' list of brand discovery's attempts, in the admin panel only
 * (access LLD §9, D12). Every attempt across workspaces; one that failed for
 * our reasons is "ours", which a customer never sees.
 */

/**
 * The list's four filters. `refused` is an attempt the product's own answer
 * stopped (`stopped`); one that could not be begun (`not_made`) is not refused.
 */
export const ADMIN_BRAND_ATTEMPT_FILTERS = [
  'all',
  'ours',
  'refused',
  'running',
] as const;

/**
 * One status per attempt: running until it ends; then `ours` when it ended
 * with our failure cause, otherwise the agent's result.
 */
export const ADMIN_BRAND_ATTEMPT_OUTCOMES = [
  'running',
  'done',
  'located',
  'stopped',
  'not_made',
  'ours',
] as const;

export const adminBrandAttemptListQuerySchema = paginationQuerySchema
  .extend({
    outcome: z.enum(ADMIN_BRAND_ATTEMPT_FILTERS).default('all'),
    workspaceId: canonicalUuidSchema.optional(),
  })
  .strict();
export type AdminBrandAttemptListQuery = z.infer<
  typeof adminBrandAttemptListQuerySchema
>;

export const adminBrandAttemptParamsSchema = z
  .object({ attemptId: canonicalUuidSchema })
  .strict();

export const adminBrandAttemptRecordParamsSchema = z
  .object({ attemptId: canonicalUuidSchema, '*': z.string().min(1) })
  .strict();

export const adminBrandAttemptSchema = z
  .object({
    id: canonicalUuidSchema,
    workspaceId: canonicalUuidSchema,
    workspaceName: z.string(),
    organizationName: z.string(),
    kind: brandAttemptKindSchema,
    /** The line the attempt is filed under; null for a company surface. */
    productKey: z.string().nullable(),
    capabilityKey: z.string().nullable(),
    surface: simulationSurfaceSchema.nullable(),
    startedAt: z.iso.datetime(),
    endedAt: z.iso.datetime().nullable(),
    outcome: z.enum(ADMIN_BRAND_ATTEMPT_OUTCOMES),
    /** The report's closed reason (why stopped, or why not made). */
    reason: z.string().nullable(),
    /** The product's own words that stopped it. */
    stoppedBy: z.string().nullable(),
    /** Our sentence, when the attempt failed for our reasons. */
    failureCause: z.string().nullable(),
    /** The model route the attempt ran on. */
    model: z.string(),
    costUsd: z.number().nullable(),
    /** Running past its kind's budget and two margins. */
    overdue: z.boolean(),
  })
  .strict();
export type AdminBrandAttempt = z.infer<typeof adminBrandAttemptSchema>;

export const adminBrandAttemptListSchema = paginatedResponseSchema(
  adminBrandAttemptSchema,
  'AdminBrandAttemptList',
);
export type AdminBrandAttemptList = z.infer<typeof adminBrandAttemptListSchema>;

export const adminBrandAttemptDetailSchema = adminBrandAttemptSchema
  .extend({
    /** In order; a job's step that located the path carries what it found. */
    steps: z.array(
      attemptStepSchema.extend({ found: attemptFoundSchema.nullable() }),
    ),
    leftBehind: z.array(z.string()),
    /** Each record part's state, null when no report arrived. */
    recordParts: z
      .record(z.enum(ATTEMPT_RECORD_PARTS), partStateSchema)
      .nullable(),
    /** The stored record's file names, empty when no record was stored. */
    files: z.array(z.string()),
  })
  .strict();
export type AdminBrandAttemptDetail = z.infer<
  typeof adminBrandAttemptDetailSchema
>;
