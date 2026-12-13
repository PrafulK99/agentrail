import type {
  simulationAnalyticsContextSchema,
  simulationAnalyticsReasonsSchema,
  simulationAnalyticsReportSchema,
  simulationEfficiencySchema,
  simulationPlacesSchema,
  tagPageSchema,
  topicPageSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import {
  agentModels,
  ask,
  daysAgo,
  domain,
  ids,
  pageOf,
  product,
  sampleId,
  scopeFailure,
  utcDay,
  workflowTitle,
} from './company.js';

import { simulationKpiBands } from '../../simulation-analytics/kpi-bands.js';

type Report = z.infer<typeof simulationAnalyticsReportSchema>;
type Metric = Report['metrics'][number];
type Rate = Omit<Metric['measure'], 'periods' | 'olderSeries'>;

const pairs = agentModels.map((pair, index) => ({
  ...pair,
  agentDisplayName: index === 0 ? 'Claude Code' : 'Codex',
  modelDisplayName: index === 0 ? 'Claude Sonnet 4.6' : 'GPT-5.4',
}));
const stepKey = 'grant_repository_access';

export function analyticsContext(): z.infer<
  typeof simulationAnalyticsContextSchema
> {
  return {
    workflows: [{ id: ids.workflow, title: workflowTitle, scenarios: 1 }],
    topics: [],
    scenarios: [
      {
        id: ids.scenario,
        workflowId: ids.workflow,
        topicId: null,
        productKey: product.key,
        kind: 'named',
        ask,
        version: 2,
      },
    ],
    // 112 runs in all, as `counts` says.
    pairs: pairs.map((pair, index) => ({
      ...pair,
      runs: index === 0 ? 64 : 48,
    })),
    steps: [
      {
        workflowVersionId: ids.workflowVersion,
        stepKey,
        title: 'Grant repository access',
      },
    ],
    counts: { runs: 112, workflows: 1, scenarios: 1, pairs: pairs.length },
    products: [
      { ...product, kind: 'workspace_product', archived: false },
      { key: 'alder', name: 'Alder', kind: 'competitor', archived: false },
    ],
  };
}

function rate(showed: number, runs: number): Rate {
  const share = showed / runs;
  return {
    rate: share,
    scenarios: { counted: 1, total: 1 },
    pooled: { rate: share, showed, runs },
    interval: {
      low: Math.max(0, share - 0.15),
      high: Math.min(1, share + 0.15),
    },
    enoughRuns: runs >= 10,
    notCounted: {
      notJudgedYet: 0,
      failedJudging: 0,
      judgedWithEarlierQuestion: 0,
      notAvailable: 0,
      excluded: 0,
      interrupted: 0,
    },
    incompleteRecords: 0,
    ofPrevious: null,
  };
}

export function analyticsReport(now: Date): Report {
  const metric = (
    name: Metric['metric'],
    buckets: readonly (readonly [showed: number, runs: number])[],
    fields: Partial<Omit<Metric, 'metric' | 'measure'>> = {},
  ): Metric => {
    const showed = buckets.reduce((sum, [count]) => sum + count, 0);
    const runs = buckets.reduce((sum, [, total]) => sum + total, 0);
    return {
      metric: name,
      subject: '',
      cohort: 'none',
      group: '',
      dimension: 'total',
      productKind: null,
      productKey: null,
      value: null,
      ...fields,
      measure: {
        ...rate(showed, runs),
        periods: buckets.map(([count, total], index) => ({
          period: `${utcDay(now, buckets.length - index - 1)}T00:00:00.000Z`,
          rate: rate(count, total),
          change: null,
        })),
        olderSeries: null,
      },
    };
  };
  const completionByPair = [
    [
      [8, 12],
      [8, 16],
      [8, 12],
      [12, 12],
    ],
    [
      [8, 12],
      [8, 12],
      [12, 16],
      [8, 12],
    ],
  ] as const;
  const completed = [
    [16, 24],
    [16, 28],
    [20, 28],
    [20, 24],
  ] as const;
  const own = {
    subject: product.key,
    cohort: 'not_named',
    productKind: 'workspace_product',
    productKey: product.key,
  };
  const competitor = {
    subject: 'alder',
    cohort: 'not_named',
    productKind: 'competitor',
    productKey: 'alder',
  };
  const pairChoices = [
    {
      id: agentModels[0].id,
      buckets: [
        [9, 14],
        [12, 14],
        [11, 14],
        [12, 14],
      ],
    },
    {
      id: agentModels[1].id,
      buckets: [
        [11, 14],
        [12, 14],
        [13, 14],
        [12, 14],
      ],
    },
  ] as const;
  const chosen = [
    [20, 28],
    [24, 28],
    [24, 28],
    [24, 28],
  ] as const;
  const competitorChosen = [
    [8, 28],
    [4, 28],
    [4, 28],
    [4, 28],
  ] as const;
  const metrics = [
    metric('got_it_done', completed),
    metric('got_it_done', completed, {
      dimension: 'workflow',
      group: ids.workflow,
    }),
    metric('got_it_done', completed, {
      dimension: 'product',
      group: product.key,
    }),
    metric('reach', [
      [24, 28],
      [28, 28],
      [28, 28],
      [24, 28],
    ]),
    metric('step', completed, { subject: stepKey }),
    ...(['choice', 'chosen'] as const).flatMap((name) => [
      metric(name, chosen, own),
      metric(name, competitorChosen, competitor),
      metric(name, chosen, {
        ...own,
        dimension: 'product',
        group: product.key,
      }),
      metric(name, competitorChosen, {
        ...competitor,
        dimension: 'product',
        group: competitor.productKey,
      }),
      ...pairChoices.flatMap(({ id, buckets }) => [
        metric(name, buckets, { ...own, dimension: 'agent_model', group: id }),
        metric(
          name,
          buckets.map(([count, total]) => [total - count, total]),
          {
            ...competitor,
            dimension: 'agent_model',
            group: id,
          },
        ),
      ]),
    ]),
    ...completionByPair.map((buckets, index) =>
      metric('got_it_done', buckets, {
        dimension: 'agent_model',
        group: index === 0 ? agentModels[0].id : agentModels[1].id,
      }),
    ),
  ];
  const steps = pairs.map(({ id }) => ({
    agentModelId: id,
    doneRuns: 9,
    medianSteps: 14,
    medianStepsAfterDeadEnd: 4,
    medianRepeatedSteps: 2,
  }));
  const tokenUse = {
    kind: 'per_finished_job' as const,
    doneRuns: 9,
    reachedRuns: 13,
    inputTokens: 4821,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 940,
    reasoningTokens: 312,
    cost: 0.047,
  };
  const tokens = pairs.map(({ id }) => ({
    agentModelId: id,
    tokens: tokenUse,
  }));
  return {
    metrics,
    kpiBands: simulationKpiBands(metrics, 84 / 112),
    research: {
      runs: 112,
      researchedRuns: 84,
      rate: 0.75,
      avgSearches: 2.4,
      avgPages: 1.8,
    },
    topicBreakdown: [],
    steps,
    tokens,
    effort: steps.map(({ agentModelId, ...stats }) => ({
      dimension: 'agent_model',
      group: agentModelId,
      agentModelId,
      steps: stats,
      tokens: tokenUse,
    })),
    failures: [
      {
        key: stepKey,
        surface: 'web_app',
        place: `https://${domain}/repositories/connect`,
        failureKind: 'product_api_error',
        answer: scopeFailure,
        productProblem: true,
        runs: 8,
        failedSteps: 8,
        pairs: pairs.map(({ id }) => ({ agentModelId: id, runs: 4 })),
        products: [{ productKey: product.key, runs: 8 }],
        examples: [{ runId: ids.run, seq: 3 }],
      },
    ],
  };
}

export function analyticsReasons(): z.infer<
  typeof simulationAnalyticsReasonsSchema
> {
  return {
    items: [
      {
        id: sampleId(191),
        runId: ids.run,
        agentModelId: agentModels[0].id,
        productKind: 'workspace_product',
        productKey: product.key,
        seq: 3,
        quote: scopeFailure,
      },
    ],
    nextCursor: null,
  };
}

export function efficiency(
  now: Date,
): z.infer<typeof simulationEfficiencySchema> {
  const cells = pairs.map(({ id }, index) => ({
    scenarioId: ids.scenario,
    agentModelId: id,
    workflowAsk: true,
    doneRuns: 9,
    medianSteps: 12 + index * 3,
  }));
  return {
    cells,
    markers: [
      {
        scenarioId: ids.scenario,
        agentModelId: agentModels[0].id,
        recommendationId: ids.fixedRecommendation,
        fixedAt: daysAgo(now, 3),
      },
    ],
    workflowMatrix: [
      {
        workflowVersionId: ids.workflowVersion,
        idealSteps: 10,
        cells: cells.map(({ agentModelId, doneRuns, medianSteps }) => ({
          agentModelId,
          doneRuns,
          medianSteps,
          ratio: medianSteps / 10,
          band: 'up_to_1_5x',
        })),
      },
    ],
    points: cells.flatMap(({ scenarioId, agentModelId, medianSteps }) =>
      [3, 2, 1].map((days) => ({
        scenarioId,
        agentModelId,
        medianSteps,
        doneRuns: 3,
        scenarioVersionId: ids.scenarioVersion,
        scenarioVersion: 2,
        workflowVersionId: ids.workflowVersion,
        modelServed:
          agentModelId === agentModels[0].id
            ? agentModels[0].model
            : agentModels[1].model,
        period: `${utcDay(now, days)}T00:00:00.000Z`,
        lastEndedAt: daysAgo(now, days),
        medianTotalTokens: 5761,
        harnessVersions: [],
        pageReadsWithoutBytes: false,
      })),
    ),
  };
}

export function places(): z.infer<typeof simulationPlacesSchema> {
  return {
    workflowAsk: true,
    pairs: pairs.map(({ id }) => ({
      agentModelId: id,
      doneRuns: 9,
      medianStepsAfterDeadEnd: 4,
      medianRepeatedSteps: 2,
      places: [
        {
          place: `https://docs.${domain}/quickstart/repositories`,
          surface: 'docs',
          runs: 7,
          medianSteps: 3,
          medianReceivedBytes: 34810,
        },
        {
          place: `https://${domain}/repositories/connect`,
          surface: 'web_app',
          runs: 9,
          medianSteps: 6,
          medianReceivedBytes: 21880,
        },
      ],
      docsRead: {
        read: {
          runs: 7,
          doneRuns: 6,
          medianSteps: 11,
          medianTotalTokens: 4910,
        },
        didNotRead: {
          runs: 7,
          doneRuns: 3,
          medianSteps: 18,
          medianTotalTokens: 7860,
        },
      },
      recommendations: [
        { id: ids.recommendation, status: 'open' },
        { id: ids.fixedRecommendation, status: 'fixed' },
      ],
    })),
  };
}

export function topics(
  page: number,
  pageSize: number,
): z.infer<typeof topicPageSchema> {
  return pageOf(
    [
      {
        id: ids.topic,
        name: 'Repository setup',
        description: 'Connect and sync GitHub repositories.',
      },
    ],
    page,
    pageSize,
  );
}

export function tags(
  now: Date,
  page: number,
  pageSize: number,
): z.infer<typeof tagPageSchema> {
  return pageOf(
    [
      {
        id: ids.tag,
        slug: 'github',
        name: 'GitHub',
        asks: 1,
        runs: 28,
        lastRunAt: daysAgo(now, 0),
      },
    ],
    page,
    pageSize,
  );
}
