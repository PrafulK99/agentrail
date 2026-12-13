'use client';
import { AlertCircle } from 'lucide-react';
import {
  formatUsd,
  type SimulationAnalyticsContext,
  type SimulationAnalyticsReport,
  type SimulationEfficiency,
  type WorkflowSummary,
} from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { cn } from '@agentrail/ui/lib/utils';
import { Card } from '@agentrail/ui/components/card';
import { Progress } from '@agentrail/ui/components/progress';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import {
  useAnalyticsContext,
  useAnalyticsReport,
  useEfficiency,
} from '../../api/simulation-analytics/queries';
import { useAllWorkflows } from '../../api/workflows/queries';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { lowSample, pairCost, shownPairs } from './agent-cards';
import { readAgentModels, type AnalyticsRange } from './filters';
import {
  InvalidFilters,
  LinkChips,
  simulationChips,
  type Write,
} from './link-filters';
import { EffortHero } from './effort-hero';
import { atcrByWorkflow, spread } from './measures';
import { PairStack } from './pair-label';
import { contextFilter, readSimulationFilter } from './screen';
import { analyticsScreenCopy } from './screen-copy';
import { Label, Section, SectionEmpty } from './section';
import { LowSample } from './share-value';
import { NoRuns } from './sparse';

const copy = analyticsScreenCopy.effort;

const BANDS = ['up_to_1_5x', '1_5_to_2x', 'over_2x'] as const;
type Band = (typeof BANDS)[number];
type Pair = SimulationAnalyticsContext['pairs'][number];
type MatrixRow = SimulationEfficiency['workflowMatrix'][number];
type Cell = MatrixRow['cells'][number];

/** Each band's bar tone and colour ink in the job-by-agent matrix. */
const BAND_LOOK = {
  up_to_1_5x: {
    bar: 'success',
    ink: 'text-[var(--tone-success-ink)]',
    dot: 'bg-[var(--dot-success)]',
  },
  '1_5_to_2x': {
    bar: 'warning',
    ink: 'text-[var(--tone-warning-ink)]',
    dot: 'bg-[var(--dot-warning)]',
  },
  over_2x: {
    bar: 'low',
    ink: 'text-[var(--tone-error-ink)]',
    dot: 'bg-[var(--color-bg-danger-solid)]',
  },
} as const satisfies Record<
  Band,
  {
    bar: 'success' | 'warning' | 'low';
    ink: string;
    dot: string;
  }
>;

const OUTCOME_INK = {
  success: 'text-[var(--tone-success-ink)]',
  warning: 'text-[var(--tone-warning-ink)]',
  error: 'text-[var(--tone-error-ink)]',
  neutral: 'text-muted-foreground',
} as const;

/** One matrix row with the job it measures: a workflow's current version, or an earlier one its runs used. */
export interface JobRow extends MatrixRow {
  readonly title: string;
  readonly productName: string | null;
  readonly earlier: boolean;
}

function productNameMap(context: SimulationAnalyticsContext) {
  return new Map(
    context.products
      .filter((product) => product.kind === 'workspace_product')
      .map((product) => [product.key, product.name ?? product.key]),
  );
}

/**
 * The matrix's rows named by their workflow: a current version through the
 * workflows list, an earlier one through the runs that point at it. A
 * version no read names is left out rather than shown without a name.
 */
export function jobRows(
  matrix: readonly MatrixRow[],
  workflows: readonly WorkflowSummary[],
  efficiency: SimulationEfficiency,
  context: SimulationAnalyticsContext,
): JobRow[] {
  const products = productNameMap(context);
  const current = new Map(
    workflows.flatMap((workflow) =>
      workflow.currentVersion
        ? [
            [
              workflow.currentVersion.id,
              {
                title: workflow.title,
                productName: workflow.productKey
                  ? (products.get(workflow.productKey) ?? workflow.productKey)
                  : null,
              },
            ] as const,
          ]
        : [],
    ),
  );
  const earlier = new Map(
    efficiency.points.flatMap((point) => {
      const scenario = context.scenarios.find(
        (one) => one.id === point.scenarioId,
      );
      const title = context.workflows.find(
        (workflow) => workflow.id === scenario?.workflowId,
      )?.title;
      const productKey = scenario?.productKey ?? null;
      return point.workflowVersionId && title
        ? [
            [
              point.workflowVersionId,
              {
                title,
                productName: productKey
                  ? (products.get(productKey) ?? productKey)
                  : null,
              },
            ] as const,
          ]
        : [];
    }),
  );
  return matrix.flatMap((row) => {
    const info =
      current.get(row.workflowVersionId) ?? earlier.get(row.workflowVersionId);
    if (info === undefined) return [];
    return [
      {
        ...row,
        title: info.title,
        productName: info.productName,
        earlier: !current.has(row.workflowVersionId),
      },
    ];
  });
}

/** One row of the Effort by workflow table, derived strictly from the period/filter-scoped report and efficiency data. */
export interface WorkflowEffortRow {
  readonly id: string;
  readonly title: string;
  readonly productName: string | null;
  readonly outcome: {
    readonly label: string;
    readonly detail: string | null;
    readonly tone: keyof typeof OUTCOME_INK;
  } | null;
  readonly stepRange: { readonly low: number; readonly high: number } | null;
  readonly cost: number | null;
  readonly unpriced: boolean;
}

type EffortEntry = SimulationAnalyticsReport['effort'][number];

function workflowOutcome(
  completion: { showed: number; runs: number } | undefined,
  matrixRow: MatrixRow | undefined,
): WorkflowEffortRow['outcome'] {
  if (completion && completion.runs > 0) {
    if (completion.showed === completion.runs) {
      return {
        label: copy.workflowOutcome.done,
        detail: copy.workflowOutcome.ofRuns(completion.showed, completion.runs),
        tone: 'success',
      };
    }
    if (completion.showed > 0) {
      return {
        label: copy.workflowOutcome.partial(completion.showed, completion.runs),
        detail: copy.workflowOutcome.failedCount(
          completion.runs - completion.showed,
        ),
        tone: 'warning',
      };
    }
    return {
      label: copy.workflowOutcome.didntFinish,
      detail: copy.workflowOutcome.ofRuns(0, completion.runs),
      tone: 'error',
    };
  }
  if (matrixRow && matrixRow.cells.length > 0) {
    const done = matrixRow.cells.some((cell) => cell.doneRuns > 0);
    return {
      label: done
        ? copy.workflowOutcome.done
        : copy.workflowOutcome.didntFinish,
      detail: null,
      tone: done ? 'success' : 'error',
    };
  }
  return null;
}

function workflowCost(effortEntries: readonly EffortEntry[]) {
  const finishedTokens = effortEntries.flatMap((entry) =>
    entry.tokens.kind === 'per_finished_job' ? [entry.tokens] : [],
  );
  if (finishedTokens.length === 0) return { cost: null, unpriced: false };
  if (finishedTokens.some((tokens) => tokens.cost === null)) {
    return { cost: null, unpriced: true };
  }
  const totalDone = finishedTokens.reduce(
    (sum, tokens) => sum + tokens.doneRuns,
    0,
  );
  if (totalDone <= 0) return { cost: null, unpriced: false };
  const totalCost = finishedTokens.reduce(
    (sum, tokens) => sum + (tokens.cost ?? 0) * tokens.doneRuns,
    0,
  );
  return { cost: totalCost / totalDone, unpriced: false };
}

/**
 * Effort by workflow rows built strictly from the period/filter-scoped
 * completion, per-agent step medians (never combined into a synthetic
 * cross-agent median), and finished-job cost, ordered by highest steps first.
 */
export function workflowEffortRows(
  workflows: readonly WorkflowSummary[],
  report: SimulationAnalyticsReport,
  efficiency: SimulationEfficiency,
  context: SimulationAnalyticsContext,
): WorkflowEffortRow[] {
  const products = productNameMap(context);
  const byWorkflow = atcrByWorkflow(report.metrics);
  const activeIds = new Set(workflows.map((workflow) => workflow.id));
  const candidates: {
    id: string;
    title: string;
    productKey: string | null;
    currentVersionId: string | null;
  }[] = [
    ...workflows.map((workflow) => ({
      id: workflow.id,
      title: workflow.title,
      productKey: workflow.productKey || null,
      currentVersionId: workflow.currentVersion?.id ?? null,
    })),
    ...context.workflows
      .filter((workflow) => !activeIds.has(workflow.id))
      .map((workflow) => ({
        id: workflow.id,
        title: workflow.title,
        productKey:
          context.scenarios.find(
            (scenario) => scenario.workflowId === workflow.id,
          )?.productKey ?? null,
        currentVersionId: null,
      })),
  ];

  const built = candidates.flatMap((wf, index) => {
    const completion = byWorkflow.get(wf.id)?.measure.pooled;
    const effortEntries = report.effort.filter(
      (entry) => entry.dimension === 'workflow' && entry.group === wf.id,
    );
    const matrixRow = wf.currentVersionId
      ? efficiency.workflowMatrix.find(
          (row) => row.workflowVersionId === wf.currentVersionId,
        )
      : undefined;
    const effortSteps = effortEntries.flatMap((entry) =>
      entry.steps && entry.steps.doneRuns > 0 ? [entry.steps.medianSteps] : [],
    );
    const matrixSteps =
      matrixRow?.cells.flatMap((cell) =>
        cell.doneRuns > 0 && cell.medianSteps !== null
          ? [cell.medianSteps]
          : [],
      ) ?? [];
    const stepValues = effortSteps.length > 0 ? effortSteps : matrixSteps;
    const hasActivity =
      (completion !== undefined && completion.runs > 0) ||
      stepValues.length > 0 ||
      effortEntries.length > 0 ||
      (matrixRow !== undefined && matrixRow.cells.length > 0);
    if (!hasActivity) return [];

    const { cost, unpriced } = workflowCost(effortEntries);
    return [
      {
        index,
        row: {
          id: wf.id,
          title: wf.title,
          productName: wf.productKey
            ? (products.get(wf.productKey) ?? wf.productKey)
            : null,
          outcome: workflowOutcome(completion, matrixRow),
          stepRange: spread(stepValues),
          cost,
          unpriced,
        },
      },
    ];
  });

  return built
    .sort((a, b) => {
      const aHigh = a.row.stepRange?.high ?? null;
      const bHigh = b.row.stepRange?.high ?? null;
      if (aHigh === null && bHigh === null) return a.index - b.index;
      if (aHigh === null) return 1;
      if (bHigh === null) return -1;
      return bHigh - aHigh || a.index - b.index;
    })
    .map(({ row }) => row);
}

export function EffortScreen({
  range,
  now,
  params,
  write,
}: {
  range: AnalyticsRange;
  now: Date;
  params: URLSearchParams;
  write: Write;
}) {
  const { organization, workspace } = useOrganization();
  const { filter, invalid } = readSimulationFilter(params, range, now);
  if (filter === null)
    return <InvalidFilters invalid={invalid} write={write} />;
  // Effort is by job, never narrowed to one product.
  const effortFilter = { ...filter };
  delete effortFilter.productKey;
  return (
    <EffortView
      key={`${organization.id}:${workspace.id}`}
      filter={effortFilter}
      params={params}
      write={write}
    />
  );
}

/** The families the Effort tab reads: the low-sample flag on each agent (`lowSample`). */
const REPORT_METRICS = ['got_it_done', 'chosen', 'result'] as const;

function EffortView({
  filter,
  params,
  write,
}: {
  filter: NonNullable<ReturnType<typeof readSimulationFilter>['filter']>;
  params: URLSearchParams;
  write: Write;
}) {
  const context = useAnalyticsContext(contextFilter(filter));
  const report = useAnalyticsReport({ ...filter, metrics: REPORT_METRICS });
  const efficiency = useEfficiency({
    from: filter.from,
    interval: filter.interval ?? 'week',
    ...(filter.agentModelId ? { agentModelId: filter.agentModelId } : {}),
    ...(filter.workflowId ? { workflowId: filter.workflowId } : {}),
    ...(filter.scenarioId ? { scenarioId: filter.scenarioId } : {}),
  });
  const workflows = useAllWorkflows();
  const failed = [context, report, efficiency, workflows].find(
    (query) => query.isError,
  );
  const loaded =
    context.data !== undefined &&
    !context.isPlaceholderData &&
    report.data !== undefined &&
    efficiency.data !== undefined &&
    workflows.data !== undefined;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <LinkChips
        chips={simulationChips({ params, context: context.data, write })}
      />
      {failed ? (
        <RequestError
          error={failed.error}
          presentation="blocking"
          retry={() => void failed.refetch()}
        />
      ) : null}
      {!loaded ? (
        failed ? null : (
          <EffortSkeleton />
        )
      ) : context.data.counts.runs === 0 ? (
        <NoRuns />
      ) : (
        <EffortContent
          context={context.data}
          report={report.data}
          efficiency={efficiency.data}
          workflows={workflows.data}
          pairs={shownPairs(context.data, readAgentModels(params))}
        />
      )}
    </div>
  );
}

function EffortSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">{analyticsScreenCopy.loading}</span>
      <Card className="gap-4 px-8 py-7" aria-hidden="true">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </Card>
      {['matrix', 'workflows', 'table'].map((key) => (
        <Card key={key} size="sm" className="gap-3 px-4" aria-hidden="true">
          <Skeleton className="h-4 w-40" />
          {[0, 1, 2, 3].map((row) => (
            <Skeleton key={row} className="h-10 w-full" />
          ))}
        </Card>
      ))}
    </div>
  );
}

function EffortContent({
  context,
  report,
  efficiency,
  workflows,
  pairs,
}: {
  context: SimulationAnalyticsContext;
  report: SimulationAnalyticsReport;
  efficiency: SimulationEfficiency;
  workflows: readonly WorkflowSummary[];
  pairs: readonly Pair[];
}) {
  const rows = jobRows(
    efficiency.workflowMatrix,
    workflows,
    efficiency,
    context,
  );
  const byWorkflow = workflowEffortRows(workflows, report, efficiency, context);
  const highest = Math.max(
    0,
    ...rows.flatMap((row) => row.cells.map((cell) => cell.ratio ?? 0)),
  );
  return (
    <>
      <EffortHero hero={efficiency.effortHero} />
      <Section title={copy.matrix} subtitle={copy.matrixSubtitle}>
        {rows.length === 0 ? (
          <SectionEmpty title={copy.noJobs} />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow className="whitespace-nowrap">
                  <TableHead>{copy.job}</TableHead>
                  {pairs.map((pair) => (
                    <TableHead key={pair.id} className="h-auto py-2.5">
                      <PairStack context={context} id={pair.id} />
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.workflowVersionId}>
                    <TableCell className="max-w-80 whitespace-normal">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{row.title}</span>
                        {row.earlier ? (
                          <Badge>{copy.earlierVersion}</Badge>
                        ) : null}
                      </span>
                      {row.idealSteps !== null || row.productName ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          {row.idealSteps === null ? null : (
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {copy.ideal(row.idealSteps)}
                            </span>
                          )}
                          {row.productName ? (
                            <Badge variant="neutral" size="xs">
                              {row.productName}
                            </Badge>
                          ) : null}
                        </span>
                      ) : null}
                    </TableCell>
                    {pairs.map((pair) => (
                      <TableCell key={pair.id}>
                        <MatrixCell
                          cell={row.cells.find(
                            (cell) => cell.agentModelId === pair.id,
                          )}
                          highest={highest}
                        />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <ul
                aria-label={copy.legend}
                className="flex flex-wrap items-center gap-4"
              >
                {BANDS.map((band) => (
                  <li key={band} className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn('size-2 rounded-full', BAND_LOOK[band].dot)}
                    />
                    {copy.bands[band]}
                  </li>
                ))}
              </ul>
              <span>{copy.ratioKey}</span>
            </div>
          </>
        )}
      </Section>
      <Section title={copy.byWorkflow} subtitle={copy.byWorkflowSubtitle}>
        {byWorkflow.length === 0 ? (
          <SectionEmpty title={copy.noJobs} />
        ) : (
          <WorkflowEffortTable rows={byWorkflow} />
        )}
      </Section>
      <Section title={copy.table} subtitle={copy.tableSubtitle}>
        <EffortTable context={context} report={report} pairs={pairs} />
      </Section>
    </>
  );
}

const DASH = <span className="text-muted-foreground">—</span>;

/** One job and agent: ratio and median steps with a band bar; steps alone without baseline; failure cue when attempted with 0 completions; a dash when never run. */
function MatrixCell({
  cell,
  highest,
}: {
  cell: Cell | undefined;
  highest: number;
}) {
  if (cell === undefined) return DASH;
  if (cell.doneRuns === 0 || cell.medianSteps === null) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--tone-error-ink)]">
        <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
        {copy.failedCell}
      </span>
    );
  }
  if (cell.ratio === null || cell.band === null)
    return (
      <span className="text-sm tabular-nums">
        {copy.steps(cell.medianSteps)}
      </span>
    );
  return (
    <span className="flex max-w-48 min-w-24 flex-col gap-1.5">
      <span className="flex items-baseline gap-2 tabular-nums">
        <span className={cn('font-semibold', BAND_LOOK[cell.band].ink)}>
          {copy.ratio(cell.ratio)}
        </span>
        <span className="text-xs text-muted-foreground">
          {copy.steps(cell.medianSteps)}
        </span>
      </span>
      <Progress
        size="sm"
        value={highest === 0 ? 0 : (cell.ratio / highest) * 100}
        tone={BAND_LOOK[cell.band].bar}
        aria-label={copy.bands[cell.band]}
      />
    </span>
  );
}

/** Effort by workflow: Workflow, period-scoped Outcome, Steps per run (per-agent median or spread with neutral bar), and Cost. */
function WorkflowEffortTable({ rows }: { rows: readonly WorkflowEffortRow[] }) {
  const NUMBER = 'text-right tabular-nums';
  const mostSteps = Math.max(0, ...rows.map((row) => row.stepRange?.high ?? 0));
  return (
    <Table>
      <TableHeader>
        <TableRow className="whitespace-nowrap">
          <TableHead>{copy.workflowCol}</TableHead>
          <TableHead>{copy.outcomeCol}</TableHead>
          <TableHead>{copy.stepsPerRun}</TableHead>
          <TableHead className="text-right">{copy.costCol}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell className="max-w-80 whitespace-normal">
              <span className="block font-medium">{row.title}</span>
              {row.productName ? (
                <Badge variant="neutral" size="xs">
                  {row.productName}
                </Badge>
              ) : null}
            </TableCell>
            <TableCell className="whitespace-normal">
              {row.outcome ? (
                <span className="flex flex-col">
                  <span
                    className={cn(
                      'text-xs font-medium',
                      OUTCOME_INK[row.outcome.tone],
                    )}
                  >
                    {row.outcome.label}
                  </span>
                  {row.outcome.detail ? (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {row.outcome.detail}
                    </span>
                  ) : null}
                </span>
              ) : (
                DASH
              )}
            </TableCell>
            <TableCell>
              {row.stepRange !== null ? (
                <span className="flex min-w-44 items-center gap-3 tabular-nums">
                  <span className="w-12 text-right font-semibold">
                    {copy.stepSpread(row.stepRange.low, row.stepRange.high)}
                  </span>
                  <Progress
                    size="sm"
                    value={
                      mostSteps === 0
                        ? 0
                        : (row.stepRange.high / mostSteps) * 100
                    }
                    tone="you"
                    aria-label={copy.stepsPerRun}
                  />
                </span>
              ) : (
                DASH
              )}
            </TableCell>
            <TableCell className={NUMBER}>
              {row.unpriced ? (
                <Label
                  text={analyticsScreenCopy.agents.unpriced}
                  hint={analyticsScreenCopy.agents.unpricedHint}
                />
              ) : row.cost !== null ? (
                <span className="font-semibold">{formatUsd(row.cost)}</span>
              ) : (
                DASH
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

function EffortTable({
  context,
  report,
  pairs,
}: {
  context: SimulationAnalyticsContext;
  report: SimulationAnalyticsReport;
  pairs: readonly Pair[];
}) {
  const NUMBER = 'text-right tabular-nums';
  const mostSteps = Math.max(
    0,
    ...pairs.map(
      (pair) =>
        report.steps.find((row) => row.agentModelId === pair.id)?.medianSteps ??
        0,
    ),
  );
  return (
    <Table>
      <TableHeader>
        <TableRow className="whitespace-nowrap">
          <TableHead>{copy.pair}</TableHead>
          <TableHead className="text-right">{copy.runs}</TableHead>
          <TableHead>{copy.stepsPerRun}</TableHead>
          <TableHead className="text-right">
            <Label text={copy.tokensPerRun} hint={copy.tokensHint} />
          </TableHead>
          <TableHead className="text-right">{copy.costPerRun}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {pairs.map((pair) => {
          const steps = report.steps.find(
            (row) => row.agentModelId === pair.id,
          );
          const usage = report.tokens.find(
            (row) => row.agentModelId === pair.id,
          )?.tokens;
          const perJob = pairCost(report, pair.id);
          return (
            <TableRow key={pair.id}>
              <TableCell>
                <span className="flex items-center gap-2">
                  <PairStack context={context} id={pair.id} />
                  {lowSample(report, pair.id) ? <LowSample /> : null}
                </span>
              </TableCell>
              <TableCell className={NUMBER}>
                {pair.runs.toLocaleString('en-US')}
              </TableCell>
              <TableCell>
                {steps ? (
                  <span className="flex min-w-40 items-center gap-3 tabular-nums">
                    <span className="w-8 text-right font-semibold">
                      {steps.medianSteps.toLocaleString('en-US')}
                    </span>
                    <Progress
                      size="sm"
                      value={
                        mostSteps === 0
                          ? 0
                          : (steps.medianSteps / mostSteps) * 100
                      }
                      tone="you"
                      aria-label={copy.stepsPerRun}
                    />
                  </span>
                ) : (
                  DASH
                )}
              </TableCell>
              {perJob ? (
                <>
                  <TableCell className={NUMBER}>
                    {compact.format(
                      perJob.inputTokens +
                        perJob.cacheReadTokens +
                        perJob.cacheWriteTokens +
                        perJob.outputTokens,
                    )}
                  </TableCell>
                  <TableCell className={NUMBER}>
                    {perJob.cost === null ? (
                      <Label
                        text={analyticsScreenCopy.agents.unpriced}
                        hint={analyticsScreenCopy.agents.unpricedHint}
                      />
                    ) : (
                      formatUsd(perJob.cost)
                    )}
                  </TableCell>
                </>
              ) : (
                <TableCell
                  colSpan={2}
                  className="text-right text-muted-foreground"
                >
                  {usage?.kind === 'no_finished_job'
                    ? copy.noFinishedJob
                    : copy.notAvailable}
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
