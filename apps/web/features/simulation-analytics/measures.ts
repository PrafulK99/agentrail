import type { SimulationAnalyticsMetric } from '@agentrail/contracts';

type Metric = SimulationAnalyticsMetric;
export type ChoiceCohort = 'not_named' | 'named' | 'head_to_head';

/** Runs that showed a result, of the runs counted. */
export interface Counts {
  readonly showed: number;
  readonly runs: number;
}

/** ATCR over the whole view: got it done, of the runs that reached the job. */
export function totalAtcr(metrics: readonly Metric[]): Metric | undefined {
  return metrics.find(
    (metric) =>
      metric.metric === 'got_it_done' &&
      metric.dimension === 'total' &&
      metric.cohort === 'none',
  );
}

/** How many judged runs reached the job at all. */
export function totalReach(metrics: readonly Metric[]): Metric | undefined {
  return metrics.find(
    (metric) =>
      metric.metric === 'reach' &&
      metric.dimension === 'total' &&
      metric.cohort === 'none',
  );
}

/** ATCR per model × harness pair, keyed by the pair's id. */
export function atcrByPair(metrics: readonly Metric[]): Map<string, Metric> {
  return new Map(
    metrics
      .filter(
        (metric) =>
          metric.metric === 'got_it_done' && metric.dimension === 'agent_model',
      )
      .map((metric) => [metric.group, metric]),
  );
}

/** ATCR per workflow, keyed by the workflow's id. */
export function atcrByWorkflow(
  metrics: readonly Metric[],
): Map<string, Metric> {
  return new Map(
    metrics
      .filter(
        (metric) =>
          metric.metric === 'got_it_done' && metric.dimension === 'workflow',
      )
      .map((metric) => [metric.group, metric]),
  );
}

function chosenRows(
  metrics: readonly Metric[],
  cohort: ChoiceCohort,
  dimension: 'total' | 'agent_model' | 'product',
  group: string | undefined,
) {
  return metrics.filter(
    (metric) =>
      metric.metric === 'chosen' &&
      metric.cohort === cohort &&
      metric.dimension === dimension &&
      (group === undefined || metric.group === group),
  );
}

function choseOwnOf(rows: readonly Metric[]): Counts | null {
  const first = rows[0];
  if (first === undefined || first.measure.pooled.runs === 0) return null;
  return {
    showed: rows
      .filter((row) => row.productKind === 'workspace_product')
      .reduce((sum, row) => sum + row.measure.pooled.showed, 0),
    runs: first.measure.pooled.runs,
  };
}

/** The same count per period, aligned with the report's periods; null where a period has no runs. */
export function choseOwnByPeriod(
  metrics: readonly Metric[],
  cohort: ChoiceCohort,
  pair: string,
): { period: string; counts: Counts | null }[] {
  const rows = chosenRows(metrics, cohort, 'agent_model', pair);
  const first = rows[0];
  if (first === undefined) return [];
  return first.measure.periods.map((period, index) => {
    const runs = period.rate.pooled.runs;
    if (runs === 0) return { period: period.period, counts: null };
    return {
      period: period.period,
      counts: {
        showed: rows
          .filter((row) => row.productKind === 'workspace_product')
          .reduce(
            (sum, row) =>
              sum + (row.measure.periods[index]?.rate.pooled.showed ?? 0),
            0,
          ),
        runs,
      },
    };
  });
}

/** One bar of "who wins": the workspace's own products together, or one other final choice. */
export interface ChoiceBar {
  readonly key: string;
  readonly kind: 'own' | 'competitor' | 'unlisted' | 'none';
  readonly metrics: readonly Metric[];
  readonly showed: number;
}

/**
 * Each final choice in the cohort, the workspace's own products as one bar,
 * most chosen first, with the runs they are counted of.
 */
export function whoWins(
  metrics: readonly Metric[],
  cohort: ChoiceCohort,
): { bars: ChoiceBar[]; runs: number } | null {
  const rows = metrics.filter(
    (metric) =>
      metric.metric === 'choice' &&
      metric.dimension === 'total' &&
      metric.cohort === cohort,
  );
  const first = rows[0];
  if (first === undefined || first.measure.pooled.runs === 0) return null;
  const own = rows.filter((row) => row.productKind === 'workspace_product');
  const bars: ChoiceBar[] = rows
    .filter((row) => row.productKind !== 'workspace_product')
    .map((row) => ({
      key: row.subject,
      kind:
        row.productKind === 'competitor'
          ? 'competitor'
          : row.productKind === 'unlisted'
            ? 'unlisted'
            : 'none',
      metrics: [row],
      showed: row.measure.pooled.showed,
    }));
  if (own.length > 0)
    bars.push({
      key: 'own',
      kind: 'own',
      metrics: own,
      showed: own.reduce((sum, row) => sum + row.measure.pooled.showed, 0),
    });
  return {
    bars: bars
      .filter((bar) => bar.showed > 0)
      .sort((a, b) => b.showed - a.showed || a.key.localeCompare(b.key)),
    runs: first.measure.pooled.runs,
  };
}

/** A share the page reads from counts, with whether it has enough runs to rank. */
export interface Share extends Counts {
  readonly rate: number;
  readonly enoughRuns: boolean;
}

/**
 * The same runs as `choseOwn`, as a share: its rate is the counts', and it
 * has enough runs when the cohort's measure does. Null when none was judged.
 */
export function choseOwnShare(
  metrics: readonly Metric[],
  cohort: ChoiceCohort,
  dimension: 'total' | 'agent_model' | 'workflow' = 'total',
  group?: string,
): Share | null {
  const rows = metrics.filter(
    (metric) =>
      metric.metric === 'chosen' &&
      metric.cohort === cohort &&
      metric.dimension === dimension &&
      (group === undefined || metric.group === group),
  );
  const counts = choseOwnOf(rows);
  const first = rows[0];
  if (counts === null || first === undefined) return null;
  return {
    ...counts,
    rate: counts.showed / counts.runs,
    enoughRuns: first.measure.enoughRuns,
  };
}

/** Every judged run of one pair, across cohorts; null when it has none. */
export function judgedRuns(
  metrics: readonly Metric[],
  pair: string,
): number | null {
  const row = metrics.find(
    (metric) =>
      metric.metric === 'chosen' &&
      metric.cohort === 'all' &&
      metric.dimension === 'agent_model' &&
      metric.group === pair,
  );
  return row === undefined || row.measure.pooled.runs === 0
    ? null
    : row.measure.pooled.runs;
}

/** Head-to-head runs added up across the alternatives they named. */
export interface HeadToHead extends Share {
  readonly won: number;
  readonly lost: number;
  readonly neither: number;
}

/**
 * Won, lost and neither over every head-to-head run with a result. Each
 * named alternative is its own group, so the groups' runs add up. Null with
 * no judged head-to-head run.
 */
export function headToHead(metrics: readonly Metric[]): HeadToHead | null {
  const rows = metrics.filter(
    (metric) =>
      metric.metric === 'result' &&
      metric.dimension === 'total' &&
      metric.cohort === 'head_to_head',
  );
  const sum = (subject: string) =>
    rows
      .filter((row) => row.subject === subject)
      .reduce((total, row) => total + row.measure.pooled.showed, 0);
  const won = rows.filter((row) => row.subject === 'won');
  const runs = won.reduce((total, row) => total + row.measure.pooled.runs, 0);
  if (runs === 0) return null;
  const wins = sum('won');
  return {
    showed: wins,
    won: wins,
    lost: sum('lost'),
    neither: sum('neither'),
    runs,
    rate: wins / runs,
    // Any alternative's record with enough runs on its own.
    enoughRuns: won.some((row) => row.measure.enoughRuns),
  };
}

/**
 * One pair's head-to-head "won" record: the agent chose the scenario's own
 * product. Another workspace product chosen in a matchup is not a win, so
 * this matches the head-to-head card, never `chosen`.
 */
function headToHeadWon(metrics: readonly Metric[], pair: string) {
  return metrics.find(
    (metric) =>
      metric.metric === 'result' &&
      metric.cohort === 'head_to_head' &&
      metric.dimension === 'agent_model' &&
      metric.group === pair &&
      metric.subject === 'won',
  );
}

/** A pair's head-to-head win rate over its judged matchups; null with none. */
export function headToHeadShare(
  metrics: readonly Metric[],
  pair: string,
): Share | null {
  const won = headToHeadWon(metrics, pair);
  if (won === undefined || won.measure.pooled.runs === 0) return null;
  const { showed, runs } = won.measure.pooled;
  return {
    showed,
    runs,
    rate: showed / runs,
    enoughRuns: won.measure.enoughRuns,
  };
}

/** One period of a pair's line: its value and counts, null where it had no runs. */
export interface SeriesPoint {
  readonly period: string;
  readonly value: Share | null;
}

/** A pair's chosen share per period in one cohort. */
export function choseOwnSeries(
  metrics: readonly Metric[],
  cohort: ChoiceCohort,
  pair: string,
): SeriesPoint[] {
  const first = chosenRows(metrics, cohort, 'agent_model', pair)[0];
  return choseOwnByPeriod(metrics, cohort, pair).map((point, index) => ({
    period: point.period,
    value: point.counts
      ? {
          ...point.counts,
          rate: point.counts.showed / point.counts.runs,
          enoughRuns: first?.measure.periods[index]?.rate.enoughRuns ?? false,
        }
      : null,
  }));
}

/** A pair's head-to-head win rate per period. */
export function headToHeadSeries(
  metrics: readonly Metric[],
  pair: string,
): SeriesPoint[] {
  const won = headToHeadWon(metrics, pair);
  if (won === undefined) return [];
  return won.measure.periods.map(({ period, rate }) => ({
    period,
    value:
      rate.pooled.runs === 0
        ? null
        : {
            showed: rate.pooled.showed,
            runs: rate.pooled.runs,
            rate: rate.pooled.showed / rate.pooled.runs,
            enoughRuns: rate.enoughRuns,
          },
  }));
}

/** A pair's job completion per period. */
export function atcrSeries(metric: Metric): SeriesPoint[] {
  return metric.measure.periods.map(({ period, rate }) => ({
    period,
    value:
      rate.rate === null || rate.pooled.runs === 0
        ? null
        : {
            showed: rate.pooled.showed,
            runs: rate.pooled.runs,
            rate: rate.rate,
            enoughRuns: rate.enoughRuns,
          },
  }));
}

/** How many competitors and unlisted products "who wins" names before rolling the rest up. */
export const WHO_WINS_SHOWN = 5;

/** One row of "who wins". */
export type WinRow =
  | { readonly kind: 'own'; readonly key: 'own'; readonly showed: number }
  | {
      readonly kind: 'competitor' | 'unlisted';
      readonly key: string;
      readonly showed: number;
      readonly metric: Metric;
    }
  | {
      readonly kind: 'other';
      readonly key: 'other';
      readonly showed: number;
      readonly products: number;
    }
  | {
      readonly kind: 'diy';
      readonly key: 'diy';
      readonly showed: number;
      readonly metric: Metric;
    }
  | {
      readonly kind: 'no_choice';
      readonly key: 'no_choice';
      readonly showed: number;
    };

/**
 * "Who wins" as rows: the workspace's own products first, then the most
 * chosen other products, the rest as one Other row, then the runs whose
 * agent built its own, then the runs with no choice. Rows that no run chose
 * are left out.
 */
export function whoWinsRows(
  metrics: readonly Metric[],
  cohort: ChoiceCohort,
  shown = WHO_WINS_SHOWN,
): { rows: WinRow[]; runs: number } | null {
  const wins = whoWins(metrics, cohort);
  if (wins === null) return null;
  const products = wins.bars.filter(
    (bar) => bar.kind === 'competitor' || bar.kind === 'unlisted',
  );
  const none = wins.bars.filter((bar) => bar.kind === 'none');
  const diy = none.find((bar) => bar.metrics[0]?.value === 'diy_built_own');
  const own = wins.bars.find((bar) => bar.kind === 'own');
  const rest = products.slice(shown);
  const noChoice = none
    .filter((bar) => bar !== diy)
    .reduce((total, bar) => total + bar.showed, 0);
  const rows: WinRow[] = [
    ...(own
      ? [{ kind: 'own' as const, key: 'own' as const, showed: own.showed }]
      : []),
    ...products.slice(0, shown).flatMap((bar) => {
      const metric = bar.metrics[0];
      return metric && (bar.kind === 'competitor' || bar.kind === 'unlisted')
        ? [{ kind: bar.kind, key: bar.key, showed: bar.showed, metric }]
        : [];
    }),
    ...(rest.length > 0
      ? [
          {
            kind: 'other' as const,
            key: 'other' as const,
            showed: rest.reduce((total, bar) => total + bar.showed, 0),
            products: rest.length,
          },
        ]
      : []),
    ...(diy?.metrics[0]
      ? [
          {
            kind: 'diy' as const,
            key: 'diy' as const,
            showed: diy.showed,
            metric: diy.metrics[0],
          },
        ]
      : []),
    ...(noChoice > 0
      ? [
          {
            kind: 'no_choice' as const,
            key: 'no_choice' as const,
            showed: noChoice,
          },
        ]
      : []),
  ];
  return { rows, runs: wins.runs };
}

/** The lowest and highest of a set of medians, never added across agents. */
export function spread(values: readonly number[]) {
  if (values.length === 0) return null;
  return { low: Math.min(...values), high: Math.max(...values) };
}
