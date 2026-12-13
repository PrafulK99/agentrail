import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
} from '../auth-tenancy/common.js';
import { bulkIdsSchema } from '../bulk-selection.js';
import {
  simulationDataPointKindSchema,
  simulationMcpSettingSchema,
  simulationRunEndingSchema,
  simulationSurfaceSchema,
} from '../simulations/closed-values.js';
import {
  SIMULATION_ATTEMPT_MAX,
  SIMULATION_RENDERED_KINDS,
  simulationRenderedRowSchema,
  simulationRunStatusSchema,
} from '../simulations/executions.js';
import {
  simulationAskTypeSchema,
  simulationFaultClassSchema,
  simulationJudgingConclusionSchema,
  simulationJudgingStatusSchema,
  simulationRecordObservabilitySchema,
  simulationRunValiditySchema,
} from '../simulations/judging.js';
import {
  customerPaginatedResponseSchema,
  customerPaginationQueryShape,
} from './common.js';

export const customerExecutionParamsSchema = z
  .strictObject({
    executionId: canonicalUuidSchema,
  })
  .meta({ id: 'CustomerExecutionParams' });

export const customerExecutionModelUsageSchema = z
  .strictObject({
    provider: z.string(),
    model: z.string(),
    tokensIn: z.string().describe('Input token count as an integer string.'),
    tokensOut: z.string().describe('Output token count as an integer string.'),
    cacheReadTokens: z.string(),
    cacheWriteTokens: z.string(),
    reasoningTokens: z.string().nullable(),
    totalTokens: z.string().describe('Total token count as an integer string.'),
    providerCalls: z.number().int(),
    costUsd: z
      .string()
      .nullable()
      .describe(
        'Cost in US dollars as a decimal string or null when unavailable.',
      ),
  })
  .meta({ id: 'CustomerExecutionModelUsage' });

/** Token and cost usage counted for an execution attempt. */
export const customerExecutionUsageSchema = z
  .strictObject({
    tokensIn: z
      .string()
      .nullable()
      .describe(
        'Input token count as an integer string or null when unavailable.',
      ),
    tokensOut: z
      .string()
      .nullable()
      .describe(
        'Output token count as an integer string or null when unavailable.',
      ),
    cacheReadTokens: z.string().nullable(),
    cacheWriteTokens: z.string().nullable(),
    reasoningTokens: z.string().nullable(),
    totalTokens: z
      .string()
      .nullable()
      .describe(
        'Total token count as an integer string or null when unavailable.',
      ),
    providerCalls: z.number().int().nullable(),
    costUsd: z
      .string()
      .nullable()
      .describe(
        'Cost in US dollars as a decimal string or null when unavailable.',
      ),
    /** Per-model token and cost breakdown for this attempt. */
    byModel: z.array(customerExecutionModelUsageSchema),
  })
  .meta({ id: 'CustomerExecutionUsage' });

const customerExecutionMcpSettingSchema = simulationMcpSettingSchema
  .default('found')
  .describe(
    '"found" leaves MCP discovery to the agent. "preinstalled" configures the product’s MCP servers before execution.',
  );

const customerSingleExecutionLaunchSchema = z.strictObject({
  scenarioId: canonicalUuidSchema,
  agentModelId: canonicalUuidSchema,
  mcpSetting: customerExecutionMcpSettingSchema,
});

const customerWorkflowBatchExecutionLaunchSchema = z.strictObject({
  workflowIds: bulkIdsSchema,
  agentModelIds: z
    .array(canonicalUuidSchema)
    .min(1)
    .max(20)
    .overwrite((ids) => [...new Set(ids)])
    .optional(),
  mcpSetting: customerExecutionMcpSettingSchema,
});

const customerScenarioBatchExecutionLaunchSchema = z.strictObject({
  scenarioIds: bulkIdsSchema,
  agentModelIds: z
    .array(canonicalUuidSchema)
    .min(1)
    .max(20)
    .overwrite((ids) => [...new Set(ids)])
    .optional(),
  mcpSetting: customerExecutionMcpSettingSchema,
});

/**
 * Request body for launching executions in the Agentrail customer API:
 * - single execution for one `(scenarioId, agentModelId)` pair
 * - batch launch for all eligible scenarios under `workflowIds` (optionally overriding `agentModelIds`)
 * - batch launch for specific `scenarioIds` (optionally overriding `agentModelIds` as a scenario × model matrix)
 */
export const customerExecutionLaunchRequestSchema = z
  .union([
    customerSingleExecutionLaunchSchema,
    customerWorkflowBatchExecutionLaunchSchema,
    customerScenarioBatchExecutionLaunchSchema,
  ])
  .meta({ id: 'CustomerExecutionLaunchRequest' });

export const customerExecutionLaunchResponseSchema = z
  .strictObject({
    batchId: canonicalUuidSchema
      .nullable()
      .describe('Batch launch UUID or null for an individual launch.'),
    executions: z.array(
      z.strictObject({
        id: canonicalUuidSchema,
        scenarioId: canonicalUuidSchema,
        agentModelId: canonicalUuidSchema,
        agent: z.string(),
        model: z.string(),
        status: z.literal('waiting'),
      }),
    ),
    skipped: z.array(
      z.strictObject({
        scenarioId: canonicalUuidSchema,
        reason: z.string(),
      }),
    ),
  })
  .meta({ id: 'CustomerExecutionLaunchResponse' });

export const customerExecutionListQuerySchema = z
  .strictObject({
    ...customerPaginationQueryShape,
    batchId: canonicalUuidSchema
      .optional()
      .describe('Only include executions in this batch.'),
    scenarioId: canonicalUuidSchema.optional(),
    workflowId: canonicalUuidSchema.optional(),
    surface: simulationSurfaceSchema
      .optional()
      .describe('Only include executions targeting this surface.'),
    agentModelId: canonicalUuidSchema.optional(),
    status: simulationRunStatusSchema.optional(),
    judgingStatus: simulationJudgingStatusSchema.optional(),
    from: canonicalDateTimeSchema.optional(),
    to: canonicalDateTimeSchema.optional(),
  })
  .refine(
    (query) =>
      query.from === undefined ||
      query.to === undefined ||
      Date.parse(query.from) < Date.parse(query.to),
    {
      message: 'The start of the date range must precede its end.',
      path: ['to'],
    },
  )
  .meta({ id: 'CustomerExecutionListQuery' });

export const customerExecutionSummarySchema = z
  .strictObject({
    id: canonicalUuidSchema,
    batchId: canonicalUuidSchema
      .nullable()
      .describe(
        'UUID of the batch this execution belongs to, or null when it has no batch.',
      ),
    scenarioId: canonicalUuidSchema.nullable(),
    workflowId: canonicalUuidSchema.nullable(),
    surface: simulationSurfaceSchema
      .nullable()
      .describe('Target surface for the execution, or null when unset.'),
    usesByok: z.boolean(),
    prompt: z.string(),
    agent: z.string(),
    model: z.string(),
    status: simulationRunStatusSchema,
    judgingStatus: simulationJudgingStatusSchema.nullable(),
    conclusion: simulationJudgingConclusionSchema.nullable(),
    usage: customerExecutionUsageSchema,
    createdAt: canonicalDateTimeSchema,
    startedAt: canonicalDateTimeSchema.nullable(),
    endedAt: canonicalDateTimeSchema.nullable(),
  })
  .meta({ id: 'CustomerExecutionSummary' });

export const customerExecutionListResponseSchema =
  customerPaginatedResponseSchema(
    customerExecutionSummarySchema,
    'CustomerExecutionListResponse',
  );

export const customerExecutionAttemptSchema = z
  .strictObject({
    attempt: z.number().int().min(1),
    startedAt: canonicalDateTimeSchema,
    endedAt: canonicalDateTimeSchema.nullable(),
    ending: simulationRunEndingSchema.nullable(),
    cause: z.string().nullable(),
    usage: customerExecutionUsageSchema,
  })
  .meta({ id: 'CustomerExecutionAttempt' });

export const customerExecutionDetailSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    batchId: canonicalUuidSchema
      .nullable()
      .describe(
        'UUID of the batch this execution belongs to, or null when it has no batch.',
      ),
    scenarioId: canonicalUuidSchema.nullable(),
    workflowId: canonicalUuidSchema.nullable(),
    surface: simulationSurfaceSchema
      .nullable()
      .describe('Target surface for the execution, or null when unset.'),
    usesByok: z.boolean(),
    status: simulationRunStatusSchema,
    ending: simulationRunEndingSchema.nullable(),
    endingCause: z.string().nullable(),
    prompt: z.string(),
    agent: z.string(),
    model: z.string(),
    currentAttempt: z.number().int().positive().nullable(),
    attempts: z.array(customerExecutionAttemptSchema),
    usage: customerExecutionUsageSchema,
    createdAt: canonicalDateTimeSchema,
    startedAt: canonicalDateTimeSchema.nullable(),
    endedAt: canonicalDateTimeSchema.nullable(),
  })
  .meta({ id: 'CustomerExecutionDetail' });

export const customerExecutionResultQuerySchema = z
  .strictObject({
    attempt: z.coerce
      .number()
      .int()
      .min(1)
      .max(SIMULATION_ATTEMPT_MAX)
      .optional()
      .describe(
        'Specific attempt number to inspect (defaults to the latest attempt).',
      ),
  })
  .meta({ id: 'CustomerExecutionResultQuery' });

/** One evaluated data-point item inside an execution result section. */
export const customerExecutionResultItemSchema = z
  .strictObject({
    faultClass: simulationFaultClassSchema.nullable().optional(),
    errorCode: z.string().nullable().optional(),
    requestSummary: z.string().nullable().optional(),
    replySummary: z.string().nullable().optional(),
    subjectHost: z.string().nullable().optional(),
    subject: z.string().nullable(),
    value: z.string(),
    seq: z.number().int().nullable(),
    evidence: z.string().nullable(),
  })
  .meta({ id: 'CustomerExecutionResultItem' });

/** One judged data-point section of an execution's structured results. */
export const customerExecutionResultSectionSchema = z
  .strictObject({
    kind: simulationDataPointKindSchema,
    label: z.string(),
    state: z.enum(['judged', 'failed', 'earlier_version', 'not_judged']),
    cause: z.string().nullable(),
    items: z.array(customerExecutionResultItemSchema),
  })
  .meta({ id: 'CustomerExecutionResultSection' });

/**
 * Structured judging results for one execution attempt in the Agentrail
 * customer API.
 */
export const customerExecutionResultSchema = z
  .strictObject({
    attempt: z.number().int().positive().nullable(),
    judgingStatus: simulationJudgingStatusSchema
      .nullable()
      .describe('Lifecycle status of judging for this attempt.'),
    runValidity: simulationRunValiditySchema.nullable(),
    askType: simulationAskTypeSchema.nullable(),
    recordObservability: simulationRecordObservabilitySchema.nullable(),
    conclusion: simulationJudgingConclusionSchema.nullable(),
    consistencyFlags: z.array(z.string()),
    recordComplete: z.boolean().nullable(),
    state: z
      .enum(['not_judged', 'judging', 'judged', 'failed', 'no_record'])
      .describe('Summary state of the structured verdict payload.'),
    cause: z.string().nullable(),
    sections: z.array(customerExecutionResultSectionSchema),
  })
  .meta({ id: 'CustomerExecutionResult' });

export const customerExecutionLogsQuerySchema = z
  .strictObject({
    attempt: z.coerce
      .number()
      .int()
      .min(1)
      .max(SIMULATION_ATTEMPT_MAX)
      .optional()
      .describe(
        'Specific attempt number to read logs for (defaults to the latest attempt).',
      ),
    fromSeq: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Return transcript entries starting at this sequence number.'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(500)
      .default(100)
      .describe(
        'Maximum number of transcript entries to return (1–500, default 100).',
      ),
    kinds: z
      .string()
      .max(200)
      .optional()
      .describe(
        `Comma-separated row kinds: ${SIMULATION_RENDERED_KINDS.join(', ')}. Omit or leave empty to include all listed kinds except usage and meta.`,
      ),
  })
  .meta({ id: 'CustomerExecutionLogsQuery' });

/**
 * Rendered agent execution log rows for one attempt, either live while running
 * or from the stored execution record once ended.
 */
export const customerExecutionLogsResponseSchema = z
  .strictObject({
    status: simulationRunStatusSchema,
    attempt: z.number().int().positive().nullable(),
    rows: z.array(simulationRenderedRowSchema),
    nextSeq: z.number().int().nullable(),
    unavailable: z.string().optional(),
  })
  .meta({ id: 'CustomerExecutionLogsResponse' });

export type CustomerExecutionParams = z.infer<
  typeof customerExecutionParamsSchema
>;
export type CustomerExecutionModelUsage = z.infer<
  typeof customerExecutionModelUsageSchema
>;
export type CustomerExecutionUsage = z.infer<
  typeof customerExecutionUsageSchema
>;
export type CustomerExecutionLaunchRequest = z.infer<
  typeof customerExecutionLaunchRequestSchema
>;
export type CustomerExecutionLaunchResponse = z.infer<
  typeof customerExecutionLaunchResponseSchema
>;
export type CustomerExecutionListQuery = z.infer<
  typeof customerExecutionListQuerySchema
>;
export type CustomerExecutionSummary = z.infer<
  typeof customerExecutionSummarySchema
>;
export type CustomerExecutionListResponse = z.infer<
  typeof customerExecutionListResponseSchema
>;
export type CustomerExecutionAttempt = z.infer<
  typeof customerExecutionAttemptSchema
>;
export type CustomerExecutionDetail = z.infer<
  typeof customerExecutionDetailSchema
>;
export type CustomerExecutionResultQuery = z.infer<
  typeof customerExecutionResultQuerySchema
>;
export type CustomerExecutionResultItem = z.infer<
  typeof customerExecutionResultItemSchema
>;
export type CustomerExecutionResultSection = z.infer<
  typeof customerExecutionResultSectionSchema
>;
export type CustomerExecutionResult = z.infer<
  typeof customerExecutionResultSchema
>;
export type CustomerExecutionLogsQuery = z.infer<
  typeof customerExecutionLogsQuerySchema
>;
export type CustomerExecutionLogsResponse = z.infer<
  typeof customerExecutionLogsResponseSchema
>;
