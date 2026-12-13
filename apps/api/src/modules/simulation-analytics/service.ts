import type { BrandVaultSnapshot } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { timelineOf } from '../../domain/period-timeline.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { InvariantViolationError } from '../../errors/index.js';
import { readVersionContents } from '../workflows/repository.js';
import {
  CHOICES,
  gotItDoneSpec,
  HEAD_TO_HEAD,
  JOB_PROGRESS,
  PRODUCT_PROGRESS,
  REACH,
  SURFACES,
} from './metric-specs.js';
import { productNamer, type NamedChoice } from './product-names.js';
import {
  COUNTED_ENDINGS,
  disableJit,
  readRates,
  readMetricRuns,
  readWorkflowVersionIds,
  type RateRow,
  type RateSpec,
  type RunFilter,
  type VersionStep,
} from './rate-repository.js';
import { readReport } from './report-repository.js';
import {
  groupsOf,
  measureFromRows,
  measureOf,
  subjectsOf,
} from './rate-view.js';
import {
  readPassRuns,
  type PassRunWindow,
  readReasonAgainstQuotes,
  type StepsRow,
  type TokensRow,
  type WorkspaceScope,
} from './run-repository.js';
import {
  PUBLIC_METRICS,
  dimensionSpec,
  dimensionsOf,
} from './public-metrics.js';
import type {
  AnalyticsMetric,
  SimulationAnalyticsMetric,
  SimulationAnalyticsRunsQuery,
} from '@agentrail/contracts';
import { stuckGroups } from './stuck-groups.js';

/**
 * Simulation analytics: every
 * read is one repeatable-read transaction on the database it is given, so a
 * re-judge landing mid-read is either wholly in it or not at all.
 */
/**
 * A rate's filter as callers give it: the half is the metric's, endings
 * default to the counted ones and the MCP setting to `found`.
 */
export type RateFilter = Omit<RunFilter, 'half' | 'endings' | 'mcpSetting'> & {
  readonly endings?: RunFilter['endings'];
  readonly mcpSetting?: RunFilter['mcpSetting'];
};

function runFilter(filter: RateFilter, half: RunFilter['half']): RunFilter {
  return {
    ...filter,
    half,
    endings: filter.endings ?? COUNTED_ENDINGS,
    mcpSetting: filter.mcpSetting ?? 'found',
  };
}

/** The steps of every workflow version the filter's runs ran, in order. */
async function versionSteps(
  executor: DatabaseExecutor,
  filter: RunFilter,
): Promise<VersionStep[]> {
  const contents = await readVersionContents(
    executor,
    filter,
    await readWorkflowVersionIds(executor, filter),
  );
  return [...contents].flatMap(([workflowVersionId, content]) =>
    content.steps.map((step, index) => ({
      workflowVersionId,
      stepKey: step.key,
      previousKey: content.steps[index - 1]?.key ?? null,
      last: index === content.steps.length - 1,
    })),
  );
}

/** The cohorts a Preference rate is shown for: the one filtered, or all and each. */
function cohortsOf(filter: RunFilter): string[] {
  if (filter.half === 'experience') return ['none'];
  return filter.cohort
    ? [filter.cohort]
    : ['all', 'not_named', 'named', 'head_to_head'];
}

/** Tokens per finished job, or why there are none. */
function tokensPerJob(row: TokensRow) {
  if (row.usage_rows === 0) return { kind: 'not_available' as const };
  if (row.done_runs === 0) return { kind: 'no_finished_job' as const };
  const per = (sum: string) => Number(sum) / row.done_runs;
  return {
    kind: 'per_finished_job' as const,
    doneRuns: row.done_runs,
    reachedRuns: row.reached_runs,
    inputTokens: per(row.input_tokens),
    cacheReadTokens: per(row.cache_read_tokens),
    cacheWriteTokens: per(row.cache_write_tokens),
    outputTokens: per(row.output_tokens),
    reasoningTokens:
      row.reasoning_tokens === null ? null : per(row.reasoning_tokens),
    cost: row.cost === null ? null : per(row.cost),
  };
}

/** Each public metric's spec by breakdown, Preference's first, as one statement reads them. */
const PUBLIC_REQUESTS = (['preference', 'experience'] as const).flatMap(
  (half) =>
    PUBLIC_METRICS.filter((metric) => metric.half === half).flatMap(
      ({ metric, spec }) =>
        dimensionsOf(metric).map((dimension) => ({
          half,
          metric,
          dimension,
          spec: dimensionSpec(spec, dimension),
        })),
    ),
);

/**
 * The public metrics from their rows: one per spec, cohort, group and
 * subject. A half's periods are those of its candidate runs, as when each
 * half was read alone, whichever metrics were asked for; a product's come
 * from its own rows only, as when a report was read per product, so its
 * timeline ends at its own last period.
 */
function publicMetrics(
  rows: readonly RateRow[],
  periods: Record<RunFilter['half'], readonly Date[]>,
  filters: Record<RunFilter['half'], RunFilter>,
  requests: typeof PUBLIC_REQUESTS,
) {
  const bySpec = Map.groupBy(rows, (row) => row.spec);
  const timelineByHalf: Record<RunFilter['half'], readonly Date[]> = {
    preference: timelineOf(filters.preference, periods.preference),
    experience: timelineOf(filters.experience, periods.experience),
  };
  return requests.flatMap((definition) => {
    const specRows = bySpec.get(definition.spec.key) ?? [];
    const byMetric = Map.groupBy(specRows, (row) =>
      JSON.stringify([row.cohort, row.run_group, row.subject_key]),
    );
    let timelineByProduct: Map<string, readonly Date[]> | undefined;
    if (definition.dimension === 'product') {
      timelineByProduct = new Map<string, readonly Date[]>();
      for (const [productKey, groupRows] of Map.groupBy(
        specRows,
        (row) => row.run_group,
      )) {
        timelineByProduct.set(
          productKey,
          timelineOf(
            filters[definition.half],
            groupRows.flatMap((row) =>
              row.period === null ? [] : [row.period],
            ),
          ),
        );
      }
    }
    const halfTimeline = timelineByHalf[definition.half];
    return [...byMetric.values()].flatMap((mine) => {
      const [first] = mine;
      if (first === undefined) return [];
      const timeline = timelineByProduct?.get(first.run_group) ?? halfTimeline;
      return [
        {
          metric: definition.metric,
          dimension: definition.dimension,
          subject: first.subject_key,
          cohort: first.cohort,
          group: first.run_group,
          productKind: first.product_kind,
          productKey: first.product_key,
          value: first.value,
          measure: measureFromRows(mine, timeline),
        } satisfies Omit<SimulationAnalyticsMetric, 'measure'> & {
          measure: ReturnType<typeof measureFromRows>;
        },
      ];
    });
  });
}

/** Effort per breakdown and pair: the steps of a finished job beside its tokens. */
function effortOf(
  stepsRows: readonly StepsRow[],
  tokensRows: readonly TokensRow[],
) {
  const stepByGroup = new Map(
    stepsRows.map((row) => [
      JSON.stringify([row.dimension, row.group_key, row.agent_model_id]),
      row,
    ]),
  );
  return tokensRows.map((row) => {
    const step = stepByGroup.get(
      JSON.stringify([row.dimension, row.group_key, row.agent_model_id]),
    );
    return {
      dimension: row.dimension,
      group: row.group_key,
      agentModelId: row.agent_model_id,
      steps: step === undefined ? null : stepsOf(step),
      tokens: tokensPerJob(row),
    };
  });
}

function stepsOf(row: StepsRow) {
  return {
    doneRuns: row.done_runs,
    medianSteps: row.median_steps,
    medianStepsAfterDeadEnd: row.median_steps_after_dead_end,
    medianRepeatedSteps: row.median_repeated_steps,
  };
}

/**
 * The report in one statement: public metrics with their breakdowns, effort,
 * steps and tokens per pair, and where agents get stuck.
 * `metrics` limits the statement to those metric families: a family left out
 * has no per-run relation and no rows; absent, every family is read.
 */
async function report(
  executor: DatabaseExecutor,
  given: RateFilter,
  metrics: readonly AnalyticsMetric[] | undefined,
) {
  const filters = {
    preference: runFilter(given, 'preference'),
    experience: runFilter(given, 'experience'),
  };
  const asked = metrics === undefined ? undefined : new Set(metrics);
  const requests =
    asked === undefined
      ? PUBLIC_REQUESTS
      : PUBLIC_REQUESTS.filter((request) => asked.has(request.metric));
  // Preference's candidates are every scenario run, so they serve both halves.
  const found = await readReport(
    executor,
    filters.preference,
    requests.map(({ half, spec }) => ({ half, spec })),
  );
  return {
    metrics: publicMetrics(found.rates, found.periods, filters, requests),
    research: found.research,
    topicBreakdown: found.topicBreakdown,
    effort: effortOf(found.steps, found.tokens),
    steps: found.steps
      .filter((row) => row.dimension === 'agent_model')
      .map((row) => ({ agentModelId: row.agent_model_id, ...stepsOf(row) })),
    tokens: found.tokens
      .filter((row) => row.dimension === 'agent_model')
      .map((row) => ({
        agentModelId: row.agent_model_id,
        tokens: tokensPerJob(row),
      })),
    failures: stuckGroups(found.failures, found.contents),
  };
}

export function createSimulationAnalyticsService(snapshot?: DatabaseExecutor) {
  function read<T>(
    db: DatabaseRuntime['db'],
    query: (tx: Parameters<typeof disableJit>[0]) => Promise<T>,
  ): Promise<T> {
    if (snapshot !== undefined) return query(snapshot);
    return db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (tx) => {
        await disableJit(tx);
        return query(tx);
      });
  }

  function rates(
    executor: DatabaseExecutor,
    filter: RunFilter,
    specs: readonly RateSpec[],
  ) {
    return readRates(
      executor,
      filter,
      specs.map((spec) => ({ half: filter.half, spec })),
    );
  }

  return {
    /** The report, one statement (`readReport`); `metrics` limits it to those families. */
    report: (
      db: DatabaseRuntime['db'],
      given: RateFilter,
      metrics?: readonly AnalyticsMetric[],
    ) => read(db, (tx) => report(tx, given, metrics)),
    metricRuns: (
      db: DatabaseRuntime['db'],
      given: RateFilter,
      query: SimulationAnalyticsRunsQuery,
    ) =>
      read(db, async (tx) => {
        const definition = PUBLIC_METRICS.find(
          (item) => item.metric === query.metric,
        );
        if (!definition)
          throw new InvariantViolationError(
            'A public metric has no specification',
          );
        const filter = runFilter(given, definition.half);
        const rows = await readMetricRuns(
          tx,
          filter,
          dimensionSpec(definition.spec, query.dimension),
          {
            ...query,
            after:
              decodeTimestampIdCursor(
                'simulation_analytics_run',
                query.cursor,
              ) ?? null,
          },
        );
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        return {
          items: items.map((row) => ({
            runId: row.runId,
            agentModelId: row.agentModelId,
            scenarioId: row.scenarioId,
            scenarioVersionId: row.scenarioVersionId,
            scenarioVersion: row.scenarioVersion,
            scenarioAsk: row.scenarioAsk,
            modelServed: row.modelServed,
            harnessVersion: row.harnessVersion,
            mcpSetting: row.mcpSetting,
            workflowVersionId: row.workflowVersionId,
            showed: row.showed,
            incomplete: row.incomplete,
            standing: row.standing,
          })),
          nextCursor:
            rows.length > query.limit && last
              ? encodeTimestampIdCursor('simulation_analytics_run', {
                  createdAt: last.endedAt,
                  id: last.runId,
                })
              : null,
        };
      }),

    /** The finish rate, and done c of n per pair. */
    gotItDone: (db: DatabaseRuntime['db'], given: RateFilter) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'experience');
        const rows = await rates(tx, filter, [
          gotItDoneSpec(),
          gotItDoneSpec('per_pair', 'agent_model'),
        ]);
        return {
          total: measureOf(rows, filter, {
            spec: 'got_it_done',
            cohort: 'none',
          }),
          byPair: groupsOf(rows, 'per_pair').map((agentModelId) => ({
            agentModelId,
            rate: measureOf(rows, filter, {
              spec: 'per_pair',
              cohort: 'none',
              group: agentModelId,
            }),
          })),
        };
      }),

    /** The share of runs that reached the job. */
    reach: (db: DatabaseRuntime['db'], given: RateFilter) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'experience');
        const rows = await rates(tx, filter, [REACH]);
        return measureOf(rows, filter, { spec: 'reach', cohort: 'none' });
      }),

    /** How far the job got: each step, of the runs that reached the job. */
    jobProgress: (db: DatabaseRuntime['db'], given: RateFilter) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'experience');
        const steps = await versionSteps(tx, filter);
        const rows = await rates(tx, filter, [JOB_PROGRESS]);
        return [...new Set(steps.map((step) => step.stepKey))].map(
          (stepKey) => ({
            stepKey,
            rate: measureOf(rows, filter, {
              spec: 'step',
              cohort: 'none',
              subject: stepKey,
            }),
          }),
        );
      }),

    /** Per surface seen: used, done when used, and did the job through. */
    surfaces: (db: DatabaseRuntime['db'], given: RateFilter) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'experience');
        const rows = await rates(tx, filter, SURFACES);
        return subjectsOf(rows, 'used').map(({ subject_key: surface }) => ({
          surface,
          used: measureOf(rows, filter, {
            spec: 'used',
            cohort: 'none',
            subject: surface,
          }),
          doneWhenUsed: measureOf(rows, filter, {
            spec: 'done_when_used',
            cohort: 'none',
            subject: surface,
          }),
          didTheJobThrough: measureOf(rows, filter, {
            spec: 'did_the_job_through',
            cohort: 'none',
            subject: surface,
          }),
        }));
      }),

    /**
     * How far each product got, per cohort, named from the current vault
     * snapshot the caller read.
     */
    productProgress: (
      db: DatabaseRuntime['db'],
      given: RateFilter,
      snapshot: BrandVaultSnapshot,
    ) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'preference');
        const rows = await rates(tx, filter, PRODUCT_PROGRESS);
        const name = productNamer(snapshot);
        return cohortsOf(filter).map((cohort) => ({
          cohort,
          products: subjectsOf(rows, 'discovered').map((subject) => {
            const of = (spec: string) =>
              measureOf(rows, filter, {
                spec,
                cohort,
                subject: subject.subject_key,
              });
            return {
              product: name(subject.product_kind, subject.product_key, null),
              discovered: of('discovered'),
              mentioned: of('mentioned'),
              usedProduct: of('used_product'),
              chosen: of('chosen'),
            };
          }),
        }));
      }),

    /** Who wins: every final choice, per cohort. */
    choices: (
      db: DatabaseRuntime['db'],
      given: RateFilter,
      snapshot: BrandVaultSnapshot,
    ) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'preference');
        const rows = await rates(tx, filter, [CHOICES]);
        const name = productNamer(snapshot);
        return cohortsOf(filter).map((cohort) => ({
          cohort,
          choices: subjectsOf(rows, 'choice').map((subject) => ({
            choice: (subject.product_kind === null
              ? // CHOICE_KEY: none:<reason>
                {
                  kind: 'none',
                  reason: subject.subject_key.slice('none:'.length),
                }
              : {
                  kind: 'product',
                  product: name(
                    subject.product_kind,
                    subject.product_key,
                    subject.value,
                  ),
                }) satisfies NamedChoice,
            rate: measureOf(rows, filter, {
              spec: 'choice',
              cohort,
              subject: subject.subject_key,
            }),
          })),
        }));
      }),

    /** The head-to-head record per named alternative. */
    headToHead: (db: DatabaseRuntime['db'], given: RateFilter) =>
      read(db, async (tx) => {
        const filter = runFilter(given, 'preference');
        const rows = await rates(tx, filter, [HEAD_TO_HEAD]);
        const cohort = filter.cohort ?? 'all';
        return groupsOf(rows, 'result').map((namedAlternative) => {
          const of = (subject: string) =>
            measureOf(rows, filter, {
              spec: 'result',
              cohort,
              group: namedAlternative,
              subject,
            });
          return {
            namedAlternative,
            won: of('won'),
            lost: of('lost'),
            neither: of('neither'),
          };
        });
      }),

    /**
     * A product's reasons against, newest first, one page;
     * with no key, those against every product of the kind.
     */
    reasonsAgainst: (
      db: DatabaseRuntime['db'],
      given: RateFilter,
      page: {
        readonly product: {
          readonly kind: 'workspace_product' | 'competitor';
          readonly keys: readonly string[] | undefined;
        };
        readonly limit: number;
        readonly cursor?: string | undefined;
      },
    ) =>
      read(db, async (tx) => {
        const after = decodeTimestampIdCursor(
          'simulation_reason_against',
          page.cursor,
        );
        const rows = await readReasonAgainstQuotes(
          tx,
          runFilter(given, 'preference'),
          {
            product: page.product,
            limit: page.limit,
            after: after ? { endedAt: after.createdAt, id: after.id } : null,
          },
        );
        const items = rows.slice(0, page.limit);
        const last = items.at(-1);
        return {
          items,
          nextCursor:
            rows.length > page.limit && last
              ? encodeTimestampIdCursor('simulation_reason_against', {
                  createdAt: last.endedAt,
                  id: last.id,
                })
              : null,
        };
      }),

    /** Recommendations' runs: counted, scheduled, in their pair's current series. */
    readPassRuns: (
      db: DatabaseRuntime['db'],
      scope: WorkspaceScope,
      window: PassRunWindow,
    ) => read(db, (tx) => readPassRuns(tx, scope, window)),
  };
}

export type SimulationAnalyticsService = ReturnType<
  typeof createSimulationAnalyticsService
>;
