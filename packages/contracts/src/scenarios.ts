import {
  bulkIdsSchema,
  bulkSelectionError,
  bulkSelectionFields,
  hasOneBulkSelection,
} from './bulk-selection.js';
import { z } from 'zod';
import {
  canonicalUuidSchema,
  commaSeparatedChoices,
  cursorSchema,
  listSearchSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
  runScheduleStatusSchema,
} from './auth-tenancy/common.js';
import { simulationSurfaceSchema } from './simulations/closed-values.js';

const scenarioListSurfaceSchema = z.enum([
  ...simulationSurfaceSchema.options,
  'any',
]);

/**
 * A scenario's closed value sets. A not-named ask names neither the product
 * nor its category; a named ask names the product; a head-to-head ask names
 * the product and one competitor. Parity with the generated database union is
 * proven by `agentrail/apps/api/test/contracts-database-enum-parity.test.ts`.
 */
export const SCENARIO_KINDS = ['not_named', 'named', 'head_to_head'] as const;

export const scenarioKindSchema = z.enum(SCENARIO_KINDS);

export type ScenarioKind = z.infer<typeof scenarioKindSchema>;

/**
 * How a run chooses its starter repository: `auto` picks from the product's
 * languages, `empty` starts with an empty directory, and `selected` clones
 * the scenario's explicit `starterRepositoryId`.
 */
export const SCENARIO_STARTER_MODES = ['auto', 'empty', 'selected'] as const;

export const scenarioStarterModeSchema = z.enum(SCENARIO_STARTER_MODES);

export type ScenarioStarterMode = z.infer<typeof scenarioStarterModeSchema>;

export const scenarioParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, scenarioId: canonicalUuidSchema })
  .strict();
export const scenarioWriteRequestSchema = z
  .object({
    productKey: z.string().min(1),
    workflowId: canonicalUuidSchema.nullable(),
    topicId: canonicalUuidSchema,
    kind: scenarioKindSchema,
    competitorKey: z.string().min(1).nullable(),
    ask: z.string().trim().min(1).max(4_000),
    persona: z.string().trim().min(1).nullable(),
    /**
     * Optional plain-text custom LLM judge criteria. Evaluated additively by
     * the judge alongside the built-in judging pipeline.
     */
    judgeInstructions: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .nullable()
      .optional(),
    heldOut: z.boolean(),
    /**
     * Optional surface tag for standalone scenarios (`workflowId === null`).
     * Ignored/disallowed when `workflowId` is set (workflow owns its surface).
     */
    surface: simulationSurfaceSchema.nullable().optional(),
    /**
     * Optional starter repository selector: omit to keep existing (or `'auto'`
     * on create), pass `null` for an empty workspace (`starterMode: 'empty'`),
     * or pass a starter repository UUID (`starterMode: 'selected'`).
     */
    starterMode: scenarioStarterModeSchema.optional(),
    starterRepositoryId: canonicalUuidSchema.nullable().optional(),
    /**
     * Whether a run's agent gets a browser. Optional: left out on create, the
     * browser is on; left out on update, the stored setting stays.
     */
    browser: z.boolean().optional(),
    tagIds: z.array(canonicalUuidSchema),
    agentModelIds: z.array(canonicalUuidSchema),
  })
  .strict()
  .refine(
    (body) => (body.kind === 'head_to_head') === (body.competitorKey !== null),
    {
      message: 'Choose one competitor for a head-to-head scenario only.',
      path: ['competitorKey'],
    },
  )
  .refine((body) => body.workflowId === null || body.surface == null, {
    message:
      'Surface can only be set on standalone scenarios without a workflow.',
    path: ['surface'],
  })
  .refine(
    (body) =>
      body.starterMode === undefined ||
      (body.starterMode === 'selected') ===
        (typeof body.starterRepositoryId === 'string'),
    {
      message:
        'Provide starterRepositoryId if and only if starterMode is selected.',
      path: ['starterRepositoryId'],
    },
  );
export const scenarioUpdateRequestSchema =
  scenarioWriteRequestSchema.safeExtend({
    baseVersionId: canonicalUuidSchema,
    // The precondition carries the exact persisted value, not a new write.
    baseState: scenarioWriteRequestSchema.safeExtend({
      persona: z.string().nullable(),
      judgeInstructions: z.string().nullable().optional(),
    }),
  });
export const scenarioVersionSchema = z
  .object({
    id: canonicalUuidSchema,
    version: z.number().int().positive(),
    ask: z.string(),
    persona: z.string().nullable(),
    judgeInstructions: z.string().nullable(),
  })
  .strict();
export const scenarioSchema = z
  .object({
    id: canonicalUuidSchema,
    productKey: z.string(),
    workflowId: canonicalUuidSchema.nullable(),
    topicId: canonicalUuidSchema,
    kind: scenarioKindSchema,
    competitorKey: z.string().nullable(),
    heldOut: z.boolean(),
    paused: z.boolean(),
    /**
     * Where the ask is done: its workflow's surface, its standalone surface tag
     * (or `any` if untagged), or null for a workflow written before surfaces.
     */
    surface: z.union([simulationSurfaceSchema, z.literal('any')]).nullable(),
    starterMode: scenarioStarterModeSchema,
    starterRepositoryId: canonicalUuidSchema.nullable(),
    /** Whether a run's agent gets a browser. */
    browser: z.boolean(),
    currentVersion: scenarioVersionSchema,
    tagIds: z.array(canonicalUuidSchema),
    agentModelIds: z.array(canonicalUuidSchema),
  })
  .strict();
const facetCount = z.number().int().nonnegative();
export const scenarioListResponseSchema = z
  .strictObject({
    items: z.array(scenarioSchema),
    nextCursor: cursorSchema.nullable(),
    counts: z.strictObject({
      status: z.record(runScheduleStatusSchema, facetCount),
      surface: z.partialRecord(scenarioListSurfaceSchema, facetCount),
    }),
  })
  .meta({ id: 'ScenarioListResponse' });
/**
 * `q` matches the current ask. `unassigned` keeps scenarios with no workflow.
 * Asks are listed in the mix's order, then by creation. The cursor is opaque.
 */
export const scenarioListQuerySchema = paginationQuerySchema
  .safeExtend({
    q: listSearchSchema.optional(),
    unassigned: z.literal('true').optional(),
    workflowId: canonicalUuidSchema.optional(),
    surface: z
      .union([simulationSurfaceSchema, z.literal('any')])
      .optional()
      .describe(
        'Filter by the workflow surface or standalone surface tag. Use any for untagged standalone scenarios.',
      ),
    status: commaSeparatedChoices(runScheduleStatusSchema.options)
      .optional()
      .describe('Filter by active or paused. Separate choices with commas.'),
  })
  .meta({ id: 'ScenarioListQuery' });
export type ScenarioListQuery = z.infer<typeof scenarioListQuerySchema>;
export const scenarioDetailSchema = scenarioSchema;
export const scenarioVersionListResponseSchema = paginatedResponseSchema(
  scenarioVersionSchema,
  'ScenarioVersionListResponse',
);
export const scenarioDeletionResponseSchema = z
  .object({ deletedScenarioId: canonicalUuidSchema })
  .strict();
export const scenarioOptionsSchema = z
  .object({
    products: z.array(z.object({ key: z.string(), name: z.string() }).strict()),
    competitors: z.array(
      z.object({ key: z.string(), name: z.string() }).strict(),
    ),
    workflows: z.array(
      z
        .object({
          id: canonicalUuidSchema,
          title: z.string(),
          productKey: z.string(),
          /** Null for a workflow written before workflows had a surface. */
          surface: simulationSurfaceSchema.nullable(),
        })
        .strict(),
    ),
    agentModels: z.array(
      z
        .object({
          id: canonicalUuidSchema,
          agent: z.string(),
          model: z.string(),
        })
        .strict(),
    ),
    starterRepositories: z
      .array(
        z
          .object({
            id: canonicalUuidSchema,
            displayName: z.string(),
            frameworks: z.array(z.string()),
            isDefault: z.boolean(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export type ScenarioWriteRequest = z.infer<typeof scenarioWriteRequestSchema>;
export type ScenarioUpdateRequest = z.infer<typeof scenarioUpdateRequestSchema>;
export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioDetail = z.infer<typeof scenarioDetailSchema>;
export type ScenarioOptions = z.infer<typeof scenarioOptionsSchema>;

export const scenarioBulkAgentModelsRequestSchema = z
  .strictObject({
    ...bulkSelectionFields,
    agentModelIds: z
      .array(canonicalUuidSchema)
      .overwrite((ids) => [...new Set(ids)]),
  })
  .refine(hasOneBulkSelection, bulkSelectionError);

export const scenarioBulkAgentModelsResponseSchema = z.strictObject({
  updatedScenarioIds: z.array(canonicalUuidSchema),
});

export const scenarioPauseRequestSchema = z.strictObject({
  scenarioIds: bulkIdsSchema,
  paused: z.boolean(),
});

export const scenarioPauseResponseSchema = z.strictObject({
  paused: z.boolean(),
  updatedScenarioIds: z.array(canonicalUuidSchema),
  unchangedScenarioIds: z.array(canonicalUuidSchema),
});

export const scenarioArchiveRequestSchema = z.strictObject({
  scenarioIds: bulkIdsSchema,
});

export const scenarioArchiveResponseSchema = z.strictObject({
  archivedScenarioIds: z.array(canonicalUuidSchema),
});

export type ScenarioBulkAgentModelsRequest = z.infer<
  typeof scenarioBulkAgentModelsRequestSchema
>;
export type ScenarioPauseRequest = z.infer<typeof scenarioPauseRequestSchema>;
export type ScenarioArchiveRequest = z.infer<
  typeof scenarioArchiveRequestSchema
>;
export type ScenarioArchiveResponse = z.infer<
  typeof scenarioArchiveResponseSchema
>;
