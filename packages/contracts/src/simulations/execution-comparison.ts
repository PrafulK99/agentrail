import { z } from 'zod';
import { analyticsAgentModelFilterSchema } from './analytics.js';
import {
  simulationMcpSettingSchema,
  simulationRunEndingSchema,
} from './closed-values.js';

export const EXECUTION_COMPARISON_LIMITS = {
  groups: 24,
  seriesPerGroup: 12,
  scenariosPerGroup: 50,
  runSamplesPerSeries: 5,
} as const;

export const executionComparisonQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    agentModelId: analyticsAgentModelFilterSchema,
    workflowId: z.uuid().optional(),
    scenarioId: z.uuid().optional(),
    productKey: z.string().min(1).max(200).optional(),
  })
  .strict()
  .refine((query) => Date.parse(query.from) < Date.parse(query.to), {
    message: 'The ending period must start before it ends.',
    path: ['to'],
  });
export type ExecutionComparisonQuery = z.infer<
  typeof executionComparisonQuerySchema
>;

const count = z.number().int().nonnegative();
const endingCounts = z.object({
  finished: count,
  agent_failed: count,
  time_limit_reached: count,
  could_not_start: count,
  interrupted: count,
});
const scenario = z.object({
  scenarioId: z.uuid(),
  scenarioVersionId: z.uuid(),
  version: count,
  ask: z.string(),
});
export const executionComparisonSeriesSchema = z.object({
  id: z.string(),
  agentModelId: z.uuid(),
  agent: z.string(),
  agentDisplayName: z.string(),
  model: z.string(),
  modelDisplayName: z.string(),
  harnessVersion: z.string().nullable(),
  servedModel: z.string().nullable(),
  candidateRuns: count,
  countedRuns: count,
  excludedRuns: count,
  scenarioVersions: count,
  endings: endingCounts,
  runSamples: z
    .array(
      z.object({
        runId: z.uuid(),
        scenarioVersionId: z.uuid(),
        ending: simulationRunEndingSchema,
      }),
    )
    .max(EXECUTION_COMPARISON_LIMITS.runSamplesPerSeries),
});
export type ExecutionComparisonSeries = z.infer<
  typeof executionComparisonSeriesSchema
>;
export const executionComparisonGroupSchema = z.object({
  id: z.string(),
  workflow: z
    .object({
      id: z.uuid(),
      versionId: z.uuid(),
      version: count,
      title: z.string(),
    })
    .nullable(),
  cohort: z.enum(['not_named', 'named', 'head_to_head']),
  productKey: z.string().nullable(),
  namedAlternative: z.string().nullable(),
  mcpSetting: simulationMcpSettingSchema,
  status: z.enum([
    'comparable',
    'single_series',
    'no_shared_scenarios',
    'incomplete_setup',
    'coverage_limit',
  ]),
  candidateRuns: count,
  countedRuns: count,
  excludedRuns: count,
  seriesCount: count,
  scenarioVersions: count,
  sharedScenarioVersions: count,
  sharedScenarios: z
    .array(scenario)
    .max(EXECUTION_COMPARISON_LIMITS.scenariosPerGroup),
  series: z
    .array(executionComparisonSeriesSchema)
    .max(EXECUTION_COMPARISON_LIMITS.seriesPerGroup),
});
export type ExecutionComparisonGroup = z.infer<
  typeof executionComparisonGroupSchema
>;
export const executionComparisonSchema = z.object({
  period: z.object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  }),
  candidateRuns: count,
  totalGroups: count,
  overflow: z.boolean(),
  limits: z.object({
    groups: z.literal(EXECUTION_COMPARISON_LIMITS.groups),
    seriesPerGroup: z.literal(EXECUTION_COMPARISON_LIMITS.seriesPerGroup),
    scenariosPerGroup: z.literal(EXECUTION_COMPARISON_LIMITS.scenariosPerGroup),
    runSamplesPerSeries: z.literal(
      EXECUTION_COMPARISON_LIMITS.runSamplesPerSeries,
    ),
  }),
  groups: z
    .array(executionComparisonGroupSchema)
    .max(EXECUTION_COMPARISON_LIMITS.groups),
});
export type ExecutionComparison = z.infer<typeof executionComparisonSchema>;
