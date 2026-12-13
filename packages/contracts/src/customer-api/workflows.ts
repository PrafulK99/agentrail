import { z } from 'zod';

import {
  canonicalUuidSchema,
  listSearchSchema,
} from '../auth-tenancy/common.js';
import { scenarioKindSchema } from '../scenarios.js';
import { simulationSurfaceSchema } from '../simulations/closed-values.js';
import {
  customerPaginatedResponseSchema,
  customerPaginationQueryShape,
} from './common.js';

export const customerWorkflowParamsSchema = z
  .strictObject({
    workflowId: canonicalUuidSchema,
  })
  .meta({ id: 'CustomerWorkflowParams' });

export const customerWorkflowListQuerySchema = z
  .strictObject({
    ...customerPaginationQueryShape,
    q: listSearchSchema.optional(),
  })
  .meta({ id: 'CustomerWorkflowListQuery' });

/** Outcome of the newest attempt at a workflow's job. */
export const customerWorkflowLastAttemptSchema = z
  .strictObject({
    result: z.enum(['done', 'located', 'stopped', 'not_made']),
    stoppedBy: z.string().nullable(),
  })
  .meta({ id: 'CustomerWorkflowLastAttempt' });

export const customerWorkflowSummarySchema = z
  .strictObject({
    id: canonicalUuidSchema,
    title: z.string(),
    productKey: z.string(),
    surface: simulationSurfaceSchema.nullable(),
    paused: z.boolean(),
    ready: z.boolean(),
    scenarioCount: z.number().int().nonnegative(),
    lastAttempt: customerWorkflowLastAttemptSchema.nullable(),
  })
  .meta({ id: 'CustomerWorkflowSummary' });

export const customerWorkflowListResponseSchema =
  customerPaginatedResponseSchema(
    customerWorkflowSummarySchema,
    'CustomerWorkflowListResponse',
  );

/**
 * Request body for creating workflow(s) from a plain-language job description
 * in the Agentrail customer API.
 */
export const customerWorkflowCreateRequestSchema = z
  .strictObject({
    job: z.string().trim().min(1).max(500),
    title: z.string().trim().min(1).max(200).optional(),
    outcome: z.string().trim().min(1).max(1_000).optional(),
    productKey: z.string().trim().min(1).optional(),
    starterRepositoryId: canonicalUuidSchema.nullable().optional(),
    surfaces: z
      .array(simulationSurfaceSchema)
      .min(1)
      .refine((surfaces) => new Set(surfaces).size === surfaces.length, {
        message: 'Name each surface once.',
      })
      .optional(),
  })
  .meta({ id: 'CustomerWorkflowCreateRequest' });

export const customerWorkflowStepSchema = z
  .strictObject({
    key: z.string(),
    title: z.string(),
  })
  .meta({ id: 'CustomerWorkflowStep' });

export const customerWorkflowScenarioItemSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    kind: scenarioKindSchema,
    ask: z.string(),
    persona: z.string().nullable(),
    paused: z.boolean(),
  })
  .meta({ id: 'CustomerWorkflowScenarioItem' });

export const customerWorkflowDetailSchema = customerWorkflowSummarySchema
  .extend({
    goal: z
      .strictObject({
        job: z.string(),
        outcome: z.string(),
      })
      .nullable(),
    steps: z.array(customerWorkflowStepSchema),
    scenarios: z.array(customerWorkflowScenarioItemSchema),
  })
  .meta({ id: 'CustomerWorkflowDetail' });

export const customerWorkflowCreateResponseSchema = z
  .strictObject({
    items: z.array(
      z.strictObject({
        workflow: customerWorkflowDetailSchema,
        created: z.boolean(),
      }),
    ),
  })
  .meta({ id: 'CustomerWorkflowCreateResponse' });

export type CustomerWorkflowParams = z.infer<
  typeof customerWorkflowParamsSchema
>;
export type CustomerWorkflowListQuery = z.infer<
  typeof customerWorkflowListQuerySchema
>;
export type CustomerWorkflowLastAttempt = z.infer<
  typeof customerWorkflowLastAttemptSchema
>;
export type CustomerWorkflowSummary = z.infer<
  typeof customerWorkflowSummarySchema
>;
export type CustomerWorkflowListResponse = z.infer<
  typeof customerWorkflowListResponseSchema
>;
export type CustomerWorkflowCreateRequest = z.infer<
  typeof customerWorkflowCreateRequestSchema
>;
export type CustomerWorkflowStep = z.infer<typeof customerWorkflowStepSchema>;
export type CustomerWorkflowScenarioItem = z.infer<
  typeof customerWorkflowScenarioItemSchema
>;
export type CustomerWorkflowDetail = z.infer<
  typeof customerWorkflowDetailSchema
>;
export type CustomerWorkflowCreateResponse = z.infer<
  typeof customerWorkflowCreateResponseSchema
>;
