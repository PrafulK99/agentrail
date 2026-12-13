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

const customerScenarioSurfaceSchema = z.union([
  simulationSurfaceSchema,
  z.literal('any'),
]);

/**
 * Starter repository selection for a standalone scenario:
 * - `"auto"`: match automatically from your product's languages
 * - `"empty"`: start in an empty directory
 * - `<uuid>`: clone that specific starter repository from `GET /v1/starter-repositories`
 */
export const customerScenarioStarterSchema = z.union([
  z.literal('auto'),
  z.literal('empty'),
  canonicalUuidSchema,
]);

export type CustomerScenarioStarter = z.infer<
  typeof customerScenarioStarterSchema
>;

export const customerScenarioParamsSchema = z
  .strictObject({
    scenarioId: canonicalUuidSchema,
  })
  .meta({ id: 'CustomerScenarioParams' });

export const customerScenarioListQuerySchema = z
  .strictObject({
    ...customerPaginationQueryShape,
    workflowId: canonicalUuidSchema.optional(),
    surface: customerScenarioSurfaceSchema
      .optional()
      .describe(
        'Use "any" to find standalone scenarios with no target surface.',
      ),
    q: listSearchSchema.optional(),
  })
  .meta({ id: 'CustomerScenarioListQuery' });

/** Customer-facing representation of one scenario in an Agentrail workspace. */
export const customerScenarioSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    workflowId: canonicalUuidSchema.nullable(),
    productKey: z.string(),
    topicId: canonicalUuidSchema,
    kind: scenarioKindSchema,
    competitorKey: z.string().nullable(),
    ask: z.string(),
    persona: z.string().nullable(),
    judgeInstructions: z
      .string()
      .nullable()
      .describe(
        'Additional instructions for judging the scenario’s execution.',
      ),
    surface: customerScenarioSurfaceSchema
      .nullable()
      .describe('The scenario’s target surface, if set.'),
    starterRepository: customerScenarioStarterSchema.nullable(),
    browser: z.boolean(),
    paused: z.boolean(),
    agentModelIds: z.array(canonicalUuidSchema),
  })
  .meta({ id: 'CustomerScenario' });

export const customerScenarioListResponseSchema =
  customerPaginatedResponseSchema(
    customerScenarioSchema,
    'CustomerScenarioListResponse',
  );

/**
 * Request body for creating a scenario via the Agentrail customer API.
 * `productKey`, `topicId`, `kind`, and `agentModelIds` all default cleanly so
 * callers can create standalone or workflow scenarios with just `{ ask }`.
 */
export const customerScenarioCreateRequestSchema = z
  .strictObject({
    productKey: z.string().trim().min(1).optional(),
    topicId: canonicalUuidSchema.optional(),
    workflowId: canonicalUuidSchema.nullable().optional(),
    kind: scenarioKindSchema.optional(),
    competitorKey: z.string().trim().min(1).nullable().optional(),
    ask: z.string().trim().min(1).max(4_000),
    persona: z.string().trim().min(1).nullable().optional(),
    judgeInstructions: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .nullable()
      .optional()
      .describe(
        'Additional instructions for judging the scenario’s execution.',
      ),
    surface: simulationSurfaceSchema
      .nullable()
      .optional()
      .describe('Target surface for a standalone scenario.'),
    starterRepository: customerScenarioStarterSchema.optional(),
    browser: z.boolean().default(true),
    agentModelIds: z
      .array(canonicalUuidSchema)
      .overwrite((ids) => [...new Set(ids)])
      .default([]),
  })
  .refine(
    (body) => {
      const hasCompetitor =
        typeof body.competitorKey === 'string' && body.competitorKey.length > 0;
      if (body.kind === undefined) return true;
      return (body.kind === 'head_to_head') === hasCompetitor;
    },
    {
      message: 'Provide competitorKey for a head-to-head scenario only.',
      path: ['competitorKey'],
    },
  )
  .refine((body) => body.workflowId == null || body.surface == null, {
    message:
      'Surface can only be set on standalone scenarios without a workflow.',
    path: ['surface'],
  })
  .refine(
    (body) => body.workflowId == null || body.starterRepository === undefined,
    {
      message:
        'Starter repository is owned by the workflow on workflow-linked scenarios.',
      path: ['starterRepository'],
    },
  )
  .meta({ id: 'CustomerScenarioCreateRequest' });

export const customerScenarioBulkCreateRequestSchema = z
  .strictObject({
    scenarios: z.array(customerScenarioCreateRequestSchema).min(1).max(100),
  })
  .meta({ id: 'CustomerScenarioBulkCreateRequest' });

export const customerScenarioBulkCreateResponseSchema = z
  .strictObject({
    items: z.array(customerScenarioSchema),
  })
  .meta({ id: 'CustomerScenarioBulkCreateResponse' });

export const customerScenarioUpdateRequestSchema = z
  .strictObject({
    productKey: z.string().trim().min(1).optional(),
    topicId: canonicalUuidSchema.optional(),
    workflowId: canonicalUuidSchema.nullable().optional(),
    kind: scenarioKindSchema.optional(),
    competitorKey: z.string().trim().min(1).nullable().optional(),
    ask: z.string().trim().min(1).max(4_000).optional(),
    persona: z.string().trim().min(1).nullable().optional(),
    judgeInstructions: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .nullable()
      .optional()
      .describe(
        'Additional instructions for judging the scenario’s execution.',
      ),
    surface: simulationSurfaceSchema
      .nullable()
      .optional()
      .describe('Target surface for a standalone scenario.'),
    starterRepository: customerScenarioStarterSchema.optional(),
    browser: z.boolean().optional(),
    paused: z.boolean().optional(),
    agentModelIds: z
      .array(canonicalUuidSchema)
      .overwrite((ids) => [...new Set(ids)])
      .optional(),
  })
  .meta({ id: 'CustomerScenarioUpdateRequest' });

export const customerScenarioDeleteResponseSchema = z
  .strictObject({
    deletedScenarioId: canonicalUuidSchema,
  })
  .meta({ id: 'CustomerScenarioDeleteResponse' });

export const customerScenarioArchiveRequestSchema = z
  .strictObject({
    scenarioIds: z
      .array(canonicalUuidSchema)
      .min(1)
      .max(100)
      .overwrite((ids) => [...new Set(ids)]),
  })
  .meta({ id: 'CustomerScenarioArchiveRequest' });

export const customerScenarioArchiveResponseSchema = z
  .strictObject({
    archivedScenarioIds: z.array(canonicalUuidSchema),
  })
  .meta({ id: 'CustomerScenarioArchiveResponse' });

export type CustomerScenarioParams = z.infer<
  typeof customerScenarioParamsSchema
>;
export type CustomerScenarioListQuery = z.infer<
  typeof customerScenarioListQuerySchema
>;
export type CustomerScenario = z.infer<typeof customerScenarioSchema>;
export type CustomerScenarioListResponse = z.infer<
  typeof customerScenarioListResponseSchema
>;
export type CustomerScenarioCreateRequest = z.infer<
  typeof customerScenarioCreateRequestSchema
>;
export type CustomerScenarioBulkCreateRequest = z.infer<
  typeof customerScenarioBulkCreateRequestSchema
>;
export type CustomerScenarioBulkCreateResponse = z.infer<
  typeof customerScenarioBulkCreateResponseSchema
>;
export type CustomerScenarioUpdateRequest = z.infer<
  typeof customerScenarioUpdateRequestSchema
>;
export type CustomerScenarioDeleteResponse = z.infer<
  typeof customerScenarioDeleteResponseSchema
>;
export type CustomerScenarioArchiveRequest = z.infer<
  typeof customerScenarioArchiveRequestSchema
>;
export type CustomerScenarioArchiveResponse = z.infer<
  typeof customerScenarioArchiveResponseSchema
>;
