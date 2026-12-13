import { z } from 'zod';
import { simulationRunStatusSchema } from './executions.js';
import { paginationQuerySchema } from '../auth-tenancy/common.js';
import {
  SIMULATION_SURFACES,
  SIMULATION_FAILURE_KINDS,
} from './closed-values.js';

export const ANALYTICS_METRICS = [
  'got_it_done',
  'reach',
  'step',
  'used',
  'done_when_used',
  'did_the_job_through',
  'discovered',
  'mentioned',
  'used_product',
  'chosen',
  'choice',
  'result',
] as const;
export const analyticsAgentModelFilterSchema = z
  .string()
  .refine(
    (value) => value.split(',').every((id) => z.uuid().safeParse(id).success),
    {
      message:
        'Expected one agent model UUID or a comma-separated list of UUIDs.',
    },
  )
  .describe('One agent model UUID or a comma-separated list of UUIDs.')
  .optional();

export const simulationAnalyticsFilterSchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }).optional(),
    interval: z.enum(['day', 'week', 'month']).optional(),
    workflowId: z.uuid().optional(),
    scenarioId: z.uuid().optional(),
    agentModelId: z.uuid().optional(),
    topicId: z.uuid().optional(),
    tagId: z.uuid().optional(),
    productKey: z.string().optional(),
    harnessVersion: z.string().optional(),
    cohort: z.enum(['not_named', 'named', 'head_to_head']).optional(),
    mcpSetting: z.enum(['found', 'preinstalled']).optional(),
    statuses: z
      .array(
        simulationRunStatusSchema.exclude([
          'waiting',
          'running',
          'couldnt_start',
          'cancelled',
        ]),
      )
      .min(1)
      .optional(),
  })
  .strict();
export type SimulationAnalyticsFilter = z.infer<
  typeof simulationAnalyticsFilterSchema
>;
export const simulationAnalyticsReportQuerySchema =
  simulationAnalyticsFilterSchema.extend({
    agentModelId: analyticsAgentModelFilterSchema,
  });
export type SimulationAnalyticsReportQuery = z.infer<
  typeof simulationAnalyticsReportQuerySchema
>;
export type AnalyticsMetric = (typeof ANALYTICS_METRICS)[number];
/**
 * The report route's `metrics`: only these metric families are computed and
 * returned. Absent, the report has every family. KPI bands read
 * `got_it_done`, `chosen` and `result`; a band whose family is left out is
 * null.
 */
export const simulationAnalyticsReportMetricsSchema = z
  .array(z.enum(ANALYTICS_METRICS))
  .min(1);

const count = z.number().int().nonnegative();
export const simulationAnalyticsRateSchema = z.object({
  rate: z.number().nullable(),
  scenarios: z.object({ counted: count, total: count }),
  pooled: z.object({ rate: z.number().nullable(), showed: count, runs: count }),
  interval: z.object({ low: z.number(), high: z.number() }).nullable(),
  enoughRuns: z.boolean(),
  notCounted: z.object({
    notJudgedYet: count,
    failedJudging: count,
    judgedWithEarlierQuestion: count,
    notAvailable: count,
    excluded: count,
    interrupted: count,
  }),
  incompleteRecords: count,
  ofPrevious: z.object({ reached: count, of: count }).nullable(),
});
export const simulationAnalyticsMeasureSchema =
  simulationAnalyticsRateSchema.extend({
    periods: z.array(
      z.object({
        period: z.iso.datetime(),
        rate: simulationAnalyticsRateSchema,
        change: z.number().nullable(),
      }),
    ),
    olderSeries: simulationAnalyticsRateSchema.nullable(),
  });
export type SimulationAnalyticsMeasure = z.infer<
  typeof simulationAnalyticsMeasureSchema
>;
export const simulationAnalyticsMetricSchema = z.object({
  metric: z.enum(ANALYTICS_METRICS),
  subject: z.string(),
  cohort: z.string(),
  group: z.string(),
  /** `product`: the product the run's scenario is about. */
  dimension: z.enum([
    'total',
    'workflow',
    'scenario',
    'agent_model',
    'product',
  ]),
  productKind: z.string().nullable(),
  productKey: z.string().nullable(),
  value: z.string().nullable(),
  measure: simulationAnalyticsMeasureSchema,
});
export type SimulationAnalyticsMetric = z.infer<
  typeof simulationAnalyticsMetricSchema
>;
export const simulationAnalyticsContextSchema = z.object({
  workflows: z.array(
    z.object({ id: z.uuid(), title: z.string(), scenarios: count }),
  ),
  topics: z.array(
    z.object({ id: z.uuid(), name: z.string(), scenarios: count }),
  ),
  scenarios: z.array(
    z.object({
      id: z.uuid(),
      workflowId: z.uuid().nullable(),
      topicId: z.uuid().nullable(),
      productKey: z.string(),
      kind: z.enum(['not_named', 'named', 'head_to_head']),
      ask: z.string(),
      version: count,
    }),
  ),
  pairs: z.array(
    z.object({
      id: z.uuid(),
      agent: z.string(),
      model: z.string(),
      agentDisplayName: z.string(),
      modelDisplayName: z.string(),
      /** The pair's runs in the window, counted as `counts.runs` is. */
      runs: count,
    }),
  ),
  steps: z.array(
    z.object({
      workflowVersionId: z.uuid(),
      stepKey: z.string(),
      title: z.string(),
    }),
  ),
  counts: z.object({
    runs: count,
    workflows: count,
    scenarios: count,
    pairs: count,
  }),
  products: z.array(
    z.object({
      kind: z.enum(['workspace_product', 'competitor']),
      key: z.string(),
      name: z.string().nullable(),
      archived: z.boolean(),
    }),
  ),
});
export type SimulationAnalyticsContext = z.infer<
  typeof simulationAnalyticsContextSchema
>;
const tokens = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('not_available') }),
  z.object({ kind: z.literal('no_finished_job') }),
  z.object({
    kind: z.literal('per_finished_job'),
    doneRuns: count,
    reachedRuns: count,
    inputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
    outputTokens: z.number(),
    reasoningTokens: z.number().nullable(),
    cost: z.number().nullable(),
  }),
]);
const simulationKpiBand = z
  .enum(['losing', 'light', 'winning', 'strong'])
  .nullable();

export const simulationAnalyticsReportSchema = z.object({
  metrics: z.array(simulationAnalyticsMetricSchema),
  kpiBands: z.object({
    researchedBeforeAnswering: simulationKpiBand,
    organicChoice: simulationKpiBand,
    headToHeadWinRate: simulationKpiBand,
    jobCompletion: simulationKpiBand,
  }),
  research: z.object({
    runs: count,
    researchedRuns: count,
    rate: z.number().nullable(),
    avgSearches: z.number().nullable(),
    avgPages: z.number().nullable(),
  }),
  topicBreakdown: z.array(
    z.object({
      topicId: z.uuid().nullable(),
      topicName: z.string(),
      runs: count,
      chosen: count,
      mentioned: count,
      rate: z.number().nullable(),
    }),
  ),
  effort: z.array(
    z.object({
      dimension: z.enum(['workflow', 'scenario', 'agent_model']),
      group: z.string(),
      agentModelId: z.uuid(),
      steps: z
        .object({
          doneRuns: count,
          medianSteps: z.number(),
          medianStepsAfterDeadEnd: z.number(),
          medianRepeatedSteps: z.number(),
        })
        .nullable(),
      tokens,
    }),
  ),
  steps: z.array(
    z.object({
      agentModelId: z.uuid(),
      doneRuns: count,
      medianSteps: z.number(),
      /** Every step after a failure on a company surface the agent never got past. */
      medianStepsAfterDeadEnd: z.number(),
      /** A change repeated after it already succeeded. */
      medianRepeatedSteps: z.number(),
    }),
  ),
  tokens: z.array(z.object({ agentModelId: z.uuid(), tokens })),
  failures: z.array(
    z.object({
      key: z.string(),
      surface: z.enum(SIMULATION_SURFACES).nullable(),
      place: z.string().nullable(),
      failureKind: z.enum(SIMULATION_FAILURE_KINDS),
      answer: z.string(),
      productProblem: z.boolean(),
      runs: count,
      failedSteps: count,
      pairs: z.array(z.object({ agentModelId: z.uuid(), runs: count })),
      /** Runs per product the run's scenario is about. */
      products: z.array(z.object({ productKey: z.string(), runs: count })),
      examples: z.array(z.object({ runId: z.uuid(), seq: count })),
    }),
  ),
});
export type SimulationAnalyticsReport = z.infer<
  typeof simulationAnalyticsReportSchema
>;
export const simulationAnalyticsRunsQuerySchema =
  simulationAnalyticsReportQuerySchema.extend({
    metric: z.enum(ANALYTICS_METRICS),
    subject: z.string().default('none'),
    dimension: z
      .enum(['total', 'workflow', 'scenario', 'agent_model', 'product'])
      .default('total'),
    group: z.string().default('none'),
    series: z.enum(['current', 'older']).default('current'),
    selection: z
      .enum([
        'counted',
        'showed',
        'not_judged',
        'failed',
        'earlier',
        'not_available',
        'excluded',
        'interrupted',
      ])
      .default('counted'),
    ...paginationQuerySchema.shape,
  });
export type SimulationAnalyticsRunsQuery = z.infer<
  typeof simulationAnalyticsRunsQuerySchema
>;
export const simulationAnalyticsRunsSchema = z.object({
  items: z.array(
    z.object({
      runId: z.uuid(),
      agentModelId: z.uuid(),
      scenarioId: z.uuid(),
      scenarioVersionId: z.uuid(),
      scenarioVersion: count,
      scenarioAsk: z.string(),
      modelServed: z.string(),
      harnessVersion: z.string().nullable(),
      mcpSetting: z.enum(['found', 'preinstalled']),
      workflowVersionId: z.uuid().nullable(),
      showed: z.boolean(),
      incomplete: z.boolean(),
      standing: z.string(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export const simulationAnalyticsReasonsQuerySchema =
  simulationAnalyticsFilterSchema.extend({
    productKind: z.enum(['workspace_product', 'competitor']),
    /**
     * One product's key, or several: the reasons against any of them, newest
     * first. Omitted: the reasons against every product of the kind.
     */
    product: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
    ...paginationQuerySchema.shape,
  });
export type SimulationAnalyticsReasonsQuery = z.infer<
  typeof simulationAnalyticsReasonsQuerySchema
>;
export const simulationAnalyticsReasonsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      runId: z.uuid(),
      agentModelId: z.uuid(),
      /** The product the quote is a reason against. */
      productKind: z.enum(['workspace_product', 'competitor']),
      productKey: z.string(),
      seq: count.nullable(),
      quote: z.string().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

/**
 * One ask's product steps per pair: over done runs in each pair's current series, where they spent
 * their steps and bytes, and the ask's counted runs split by whether they
 * read the company's docs. A run with no workflow is done when it chose the
 * workspace's product.
 */
export const simulationPlacesQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }).optional(),
    scenarioId: z.uuid(),
  })
  .strict();
export type SimulationPlacesQuery = z.infer<typeof simulationPlacesQuerySchema>;
const docsReadGroup = z.object({
  runs: count,
  /** Of `runs`: used the product, or, with no workflow, chose it. */
  doneRuns: count,
  /** Over done runs; null with none. */
  medianSteps: z.number().nullable(),
  /** Over done runs; null when none reported usage, never zero. */
  medianTotalTokens: z.number().nullable(),
});
export const simulationPlacesSchema = z.object({
  /** True when the ask's runs have a workflow, false when they have none; null with no counted run. */
  workflowAsk: z.boolean().nullable(),
  pairs: z.array(
    z.object({
      agentModelId: z.uuid(),
      doneRuns: count,
      /** Median over done runs of every step after a failure the agent never got past; null with no done run. */
      medianStepsAfterDeadEnd: z.number().nullable(),
      /** Median over done runs of changes repeated after they succeeded; null with no done run. */
      medianRepeatedSteps: z.number().nullable(),
      /** In journey order: the median position at which runs first reached each place. */
      places: z.array(
        z.object({
          /** Host kept, run-to-run values written `<id>`. */
          place: z.string(),
          surface: z.enum(SIMULATION_SURFACES),
          /** Done runs that touched the place. */
          runs: count,
          /** Over those runs. */
          medianSteps: z.number(),
          /** Over those runs with a network exchange there; null with none, never zero. */
          medianReceivedBytes: z.number().nullable(),
        }),
      ),
      /** A comparison, never proof that reading the docs helps. */
      docsRead: z.object({ read: docsReadGroup, didNotRead: docsReadGroup }),
      /** Open and Fixed recommendations whose place these runs touched (host left out of the match). */
      recommendations: z.array(
        z.object({ id: z.uuid(), status: z.enum(['open', 'fixed']) }),
      ),
    }),
  ),
});
export type SimulationPlaces = z.infer<typeof simulationPlacesSchema>;

/** Median product steps and tokens per done run, per ask and pair, over the window and over time (optimisation 5.5, 6). */
export const simulationEfficiencyQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }).optional(),
    interval: z.enum(['day', 'week', 'month']),
    agentModelId: analyticsAgentModelFilterSchema,
    workflowId: z.uuid().optional(),
    scenarioId: z.uuid().optional(),
  })
  .strict();
export type SimulationEfficiencyQuery = z.infer<
  typeof simulationEfficiencyQuerySchema
>;
const effortPhase = z.enum(['research', 'verify', 'understand']);
export const simulationEffortHeroSchema = z.object({
  dominantPhase: effortPhase.nullable(),
  phases: z.object({
    researchSeconds: z.number().nonnegative(),
    verifySeconds: z.number().nonnegative(),
    understandSeconds: z.number().nonnegative(),
    totalSeconds: z.number().nonnegative(),
    researchShare: z.number().min(0).max(1),
    verifyShare: z.number().min(0).max(1),
    understandShare: z.number().min(0).max(1),
  }),
  latestRun: z
    .object({
      runId: z.uuid(),
      totalSeconds: z.number().nonnegative(),
      phases: z.array(
        z.object({
          phase: effortPhase,
          share: z.number().min(0).max(1),
          seconds: z.number().nonnegative(),
        }),
      ),
    })
    .nullable(),
  typicalSucceededSteps: z.number().nullable(),
  failedSteps: z.number().nullable(),
  failedDeltaPercent: z.number().nullable(),
  blockedWorkflowCount: count,
  blockedWorkflowSampleSteps: count.nullable(),
  avgCostPerRunUsd: z.number().nullable(),
  avgTokensPerRun: z.number().nullable(),
  runCount: count,
});

export const simulationEfficiencySchema = z.object({
  effortHero: simulationEffortHeroSchema.nullish(),
  /**
   * The heat map: per ask and pair with a counted run in the window, in the
   * pair's current series, over its done runs. With no done run, `doneRuns`
   * is 0 and `medianSteps` null, and the cell is blank.
   */
  cells: z.array(
    z.object({
      scenarioId: z.uuid(),
      agentModelId: z.uuid(),
      workflowAsk: z.boolean(),
      doneRuns: count,
      medianSteps: z.number().nullable(),
    }),
  ),
  /**
   * Per ask and pair, each recommendation that is Fixed now and whose place
   * the ask's done runs touched on that pair, at when it became Fixed. One
   * that came back or was muted after Fixed has none.
   */
  markers: z.array(
    z.object({
      scenarioId: z.uuid(),
      agentModelId: z.uuid(),
      recommendationId: z.uuid(),
      fixedAt: z.iso.datetime({ offset: true }),
    }),
  ),
  workflowMatrix: z.array(
    z.object({
      workflowVersionId: z.uuid(),
      idealSteps: count.nullable(),
      cells: z.array(
        z.object({
          agentModelId: z.uuid(),
          doneRuns: count,
          medianSteps: z.number().nonnegative().nullable(),
          ratio: z.number().nonnegative().nullable(),
          band: z.enum(['up_to_1_5x', '1_5_to_2x', 'over_2x']).nullable(),
        }),
      ),
    }),
  ),
  /** Per series and period; a period with no done run has no point. */
  points: z.array(
    z.object({
      scenarioId: z.uuid(),
      scenarioVersionId: z.uuid(),
      scenarioVersion: count,
      agentModelId: z.uuid(),
      /** Null on an ask with no workflow. With the scenario version, pair and model served, the series. */
      workflowVersionId: z.uuid().nullable(),
      modelServed: z.string(),
      period: z.iso.datetime({ offset: true }),
      doneRuns: count,
      /** When the series' last done run of the period ended; of two series in one period, the later is the newer. */
      lastEndedAt: z.iso.datetime({ offset: true }),
      medianSteps: z.number(),
      /** Null when no done run reported usage, never zero. */
      medianTotalTokens: z.number().nullable(),
      /** The harness versions the period's done runs reported; a change is a marker. */
      harnessVersions: z.array(z.string()),
      /** A done run read a page with no bytes recorded: on its agent's provider's side, or with no response. */
      pageReadsWithoutBytes: z.boolean(),
    }),
  ),
});
export type SimulationEfficiency = z.infer<typeof simulationEfficiencySchema>;

export const simulationCompetitorComparisonQuerySchema = z.strictObject({
  ...simulationAnalyticsReportQuerySchema.pick({
    from: true,
    to: true,
    agentModelId: true,
    cohort: true,
    productKey: true,
  }).shape,
  competitorKey: z.string().optional(),
  ...paginationQuerySchema.shape,
});
export type SimulationCompetitorComparisonQuery = z.infer<
  typeof simulationCompetitorComparisonQuerySchema
>;

const competitorBrand = z.strictObject({
  kind: z.enum(['workspace_product', 'competitor']),
  key: z.string(),
  name: z.string().nullable(),
  archived: z.boolean(),
});
const competitorRate = z.strictObject({
  count,
  runs: count,
  share: z.number().nullable(),
  interval: z.object({ low: z.number(), high: z.number() }).nullable(),
});

export const COMPETITOR_FUNNEL_STAGES = [
  'discovered',
  'visitedDocs',
  'mentioned',
  'usedInCode',
  'chosen',
] as const;
const competitorFunnelStage = z.enum(COMPETITOR_FUNNEL_STAGES);
const competitorFunnel = z.strictObject({
  discovered: competitorRate,
  visitedDocs: competitorRate,
  mentioned: competitorRate,
  usedInCode: competitorRate,
  chosen: competitorRate,
});
const competitorPeriodRate = competitorRate.extend({
  period: z.iso.datetime(),
});

export const simulationCompetitorComparisonSchema = z
  .strictObject({
    brands: z.array(
      competitorBrand.extend({
        funnel: competitorFunnel,
        chosenShare: z.array(competitorPeriodRate),
        discoveredShare: z.array(competitorPeriodRate),
        largestDrop: z
          .strictObject({
            stage: competitorFunnelStage,
            percentagePoints: z.number().negative(),
          })
          .nullable(),
      }),
    ),
    rivals: competitorFunnel,
    granularity: z.enum(['day', 'week']),
    headToHead: z.array(
      z.strictObject({
        productKey: z.string(),
        competitorKey: z.string(),
        won: count,
        lost: count,
        neither: count,
      }),
    ),
    reasons: z.array(
      z.strictObject({
        competitorKey: z.string(),
        quotes: z.array(
          z.strictObject({
            runId: z.uuid(),
            productKey: z.string(),
            endedAt: z.iso.datetime(),
            quote: z.string(),
            seq: z.number().int().nullable(),
          }),
        ),
      }),
    ),
    nextCursor: paginationQuerySchema.shape.cursor.unwrap().nullable(),
  })
  .meta({ id: 'SimulationCompetitorComparison' });
