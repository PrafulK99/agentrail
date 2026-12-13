'use client';
import { useState } from 'react';
import { PageSample } from '../tour/page-sample';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { Card } from '@agentrail/ui/components/card';
import {
  simulationAnalyticsReportQuerySchema,
  type SimulationAnalyticsContext,
  type SimulationAnalyticsFilter,
  type SimulationAnalyticsReport,
  type SimulationAnalyticsReportQuery,
  type WorkflowSummary,
} from '@agentrail/contracts';
import {
  useAnalyticsContext,
  useAnalyticsReport,
} from '../../api/simulation-analytics/queries';
import {
  useAllWorkflows,
  useWorkflowOptions,
} from '../../api/workflows/queries';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { analyticsScreenCopy as copy } from './screen-copy';
import { Kpis } from './kpis';
import { AgentTable, shownPairs } from './agent-cards';
import { TrendCard } from './trend-chart';
import {
  WorkflowTable,
  type ProductChoice,
  type WorkflowRow,
} from './workflow-table';
import { TopicTable } from './topic-table';
import { WhoWins, type OwnName } from './who-wins';
import type { ChoiceCohort } from './measures';
import { NoRuns } from './sparse';
import {
  InvalidFilters,
  LinkChips,
  simulationChips,
  type Write,
} from './link-filters';
import { rangeWindow, readAgentModels, type AnalyticsRange } from './filters';

export function AnalyticsScreen({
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
  return (
    <AnalyticsWorkspace
      key={`${organization.id}:${workspace.id}`}
      range={range}
      now={now}
      params={params}
      write={write}
    />
  );
}

/** The link's filters each simulation read takes, by the field the API names them. */
export const FILTER_FIELDS = {
  mcpSetting: { parameter: 'mcp', label: copy.mcp },
  topicId: { parameter: 'topic', label: copy.topic },
  tagId: { parameter: 'tag', label: copy.tag },
  workflowId: { parameter: 'workflow', label: copy.workflowFilter },
  scenarioId: { parameter: 'scenario', label: copy.scenarioFilter },
  agentModelId: { parameter: 'pair', label: copy.pair },
} as const;

/** The simulation filter the link asks for over the range, or the filters it names wrongly. */
export function readSimulationFilter(
  params: URLSearchParams,
  range: AnalyticsRange,
  now: Date,
) {
  const { from, interval } = rangeWindow(range, now);
  const parsed = simulationAnalyticsReportQuerySchema.safeParse({
    from,
    interval,
    mcpSetting: params.get('mcp') ?? 'found',
    topicId: params.get('topic') ?? undefined,
    tagId: params.get('tag') ?? undefined,
    workflowId: params.get('workflow') ?? undefined,
    scenarioId: params.get('scenario') ?? undefined,
    agentModelId: params.get('pair') ?? undefined,
    productKey: params.get('product') ?? undefined,
    ...(params.get('interrupted') === 'yes'
      ? { statuses: ['finished', 'failed', 'timed_out', 'interrupted'] }
      : {}),
  });
  if (parsed.success) return { filter: parsed.data, invalid: [] };
  const invalid = Object.entries(FILTER_FIELDS)
    .filter(([field]) =>
      parsed.error.issues.some((issue) => issue.path[0] === field),
    )
    .map(([, value]) => value);
  return { filter: null, invalid };
}

/** The context's filter: every agent, so the Agents filter and its counts list them all. */
export function contextFilter(
  filter: SimulationAnalyticsReportQuery,
): SimulationAnalyticsFilter {
  const everyAgent = { ...filter };
  delete everyAgent.agentModelId;
  return everyAgent;
}

function AnalyticsWorkspace({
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
  const { filter, invalid } = readSimulationFilter(params, range, now);
  if (filter === null)
    return <InvalidFilters invalid={invalid} write={write} />;
  return <AnalyticsPageData params={params} write={write} filter={filter} />;
}

type AnalyticsViewProps = {
  params: URLSearchParams;
  write: Write;
  filter: SimulationAnalyticsReportQuery;
};

/** The families the Simulations tab reads: KPIs, agent cards, who wins, trend and workflow table. */
const REPORT_METRICS = ['got_it_done', 'chosen', 'choice', 'result'] as const;

/**
 * Every read the tab needs, asked at once: the report, workflows and options
 * do not depend on the context, so they never wait behind its sample gate.
 */
function useAnalyticsReads(filter: SimulationAnalyticsReportQuery) {
  const context = useAnalyticsContext(contextFilter(filter));
  const report = useAnalyticsReport({ ...filter, metrics: REPORT_METRICS });
  const workflows = useAllWorkflows();
  const options = useWorkflowOptions(undefined);
  return { context, report, workflows, options };
}
type AnalyticsReads = ReturnType<typeof useAnalyticsReads>;

function AnalyticsPageData(props: AnalyticsViewProps) {
  const reads = useAnalyticsReads(props.filter);
  const { context } = reads;
  const [hasSeenRuns, setHasSeenRuns] = useState(false);
  if (!hasSeenRuns && (context.data?.counts.runs ?? 0) > 0)
    setHasSeenRuns(true);
  const empty =
    !hasSeenRuns &&
    !context.isError &&
    [
      'topic',
      'tag',
      'workflow',
      'scenario',
      'pair',
      'product',
      'mcp',
      'interrupted',
    ].every((key) => !props.params.has(key)) &&
    context.data?.counts.runs === 0;
  return (
    <PageSample
      pending={context.isPending && !hasSeenRuns}
      empty={empty}
      sample={<SampleAnalyticsView {...props} />}
    >
      <AnalyticsView {...props} reads={reads} />
    </PageSample>
  );
}

function SampleAnalyticsView(props: AnalyticsViewProps) {
  const reads = useAnalyticsReads(props.filter);
  return <AnalyticsView {...props} reads={reads} />;
}

/** The loading shape of each section: the KPI strip, the agent cards, Who wins and the chart, the workflows. */
function AnalyticsSkeleton() {
  return (
    <div className="flex flex-col gap-4" role="status">
      <span className="sr-only">{copy.loading}</span>
      <Card
        className="grid grid-cols-2 gap-px bg-foreground/10 py-0 xl:grid-cols-4"
        aria-hidden="true"
      >
        {['research', 'organic', 'matchups', 'completion'].map((key) => (
          <div key={key} className="flex flex-col gap-2 bg-card px-5 py-4">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-20" />
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-1 w-full" />
          </div>
        ))}
      </Card>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-hidden="true">
        {[0, 1, 2, 3].map((key) => (
          <Card key={key} size="sm" className="gap-3 px-4">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-8 w-full" />
          </Card>
        ))}
      </div>
      {['wins', 'trend', 'workflows'].map((key) => (
        <Card key={key} size="sm" className="gap-3 px-4" aria-hidden="true">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-48 w-full" />
        </Card>
      ))}
    </div>
  );
}

/**
 * The workspace's products by key: the current Brand Vault's, then any the
 * period's runs name, archived ones included, so a product's runs keep
 * their real name.
 */
function productChoices(
  options: readonly { key: string; name: string }[],
  context: SimulationAnalyticsContext,
): ProductChoice[] {
  const named = new Map(options.map((product) => [product.key, product.name]));
  for (const product of context.products)
    if (product.kind === 'workspace_product' && !named.has(product.key))
      named.set(product.key, product.name ?? product.key);
  return [...named].map(([key, name]) => ({ key, name }));
}

/** Whether the period's report counts any run of this workflow. */
function hasRunsIn(report: SimulationAnalyticsReport, workflowId: string) {
  return (
    report.metrics.some(
      (metric) =>
        (metric.metric === 'got_it_done' || metric.metric === 'chosen') &&
        metric.dimension === 'workflow' &&
        metric.group === workflowId &&
        metric.measure.pooled.runs > 0,
    ) ||
    report.effort.some(
      (row) =>
        row.dimension === 'workflow' &&
        row.group === workflowId &&
        row.steps !== null &&
        row.steps.doneRuns > 0,
    )
  );
}

/** Active workflows, then archived ones the period's report has runs for, each with its product. */
function workflowRows(
  workflows: readonly WorkflowSummary[],
  context: SimulationAnalyticsContext,
  report: SimulationAnalyticsReport,
  product: string | undefined,
): WorkflowRow[] {
  const active = new Set(workflows.map((workflow) => workflow.id));
  const rows: WorkflowRow[] = [
    ...workflows.map((workflow) => ({
      id: workflow.id,
      title: workflow.title,
      productKey: workflow.productKey,
      surface: workflow.surface,
      paused: workflow.paused,
      archived: false,
    })),
    ...context.workflows
      .filter(
        (workflow) =>
          !active.has(workflow.id) && hasRunsIn(report, workflow.id),
      )
      .map((workflow) => ({
        id: workflow.id,
        title: workflow.title,
        productKey:
          context.scenarios.find(
            (scenario) => scenario.workflowId === workflow.id,
          )?.productKey ?? null,
        surface: null,
        paused: false,
        archived: true,
      })),
  ];
  return product === undefined
    ? rows
    : rows.filter((row) => row.productKey === product);
}

/**
 * What the page reads from its sources: the workspace's products and their
 * names, its workflow rows, and what to call its own products.
 */
function pageShape(
  context: SimulationAnalyticsContext | undefined,
  report: SimulationAnalyticsReport | undefined,
  vault: readonly { key: string; name: string }[] | undefined,
  workflows: readonly WorkflowSummary[] | undefined,
  product: string | undefined,
) {
  const products = context && vault ? productChoices(vault, context) : [];
  const nameOf = (key: string) =>
    products.find((one) => one.key === key)?.name ?? key;
  const [only, ...others] = vault ?? [];
  return {
    products,
    nameOf,
    rows:
      context && report && workflows
        ? workflowRows(workflows, context, report, product)
        : [],
    ownName: product
      ? nameOf(product)
      : only && others.length === 0
        ? only.name
        : copy.yourProducts,
  };
}

/**
 * The product the chip row names. The Workflows table's selector names it
 * when that table is on the page with more than one product; otherwise (no
 * runs, or By topic) the chip and its clear button stay.
 */
function productChip({
  product,
  products,
  nameOf,
  hasWorkflows,
  runs,
}: {
  product: string | undefined;
  products: readonly ProductChoice[];
  nameOf: (key: string) => string;
  hasWorkflows: boolean;
  /** The period's runs once the page has loaded, else 0. */
  runs: number;
}) {
  if (product === undefined) return undefined;
  const selectorShown = runs > 0 && hasWorkflows && products.length > 1;
  return selectorShown ? undefined : nameOf(product);
}

function AnalyticsView({
  reads: { context, report, workflows, options },
  params,
  write,
  filter,
}: AnalyticsViewProps & { reads: AnalyticsReads }) {
  const { workspace } = useOrganization();
  const product = filter.productKey;
  const cohort: ChoiceCohort =
    (['named', 'head_to_head'] as const).find(
      (one) => one === params.get('choice'),
    ) ?? 'not_named';
  const setCohort = (next: ChoiceCohort) =>
    write({ choice: next === 'not_named' ? undefined : next });
  const failed = [context, report, workflows, options].find(
    (query) => query.isError,
  );
  const loaded =
    context.data !== undefined &&
    !context.isPlaceholderData &&
    report.data !== undefined &&
    workflows.data !== undefined &&
    options.data !== undefined;
  const { products, nameOf, rows, ownName } = pageShape(
    context.data,
    report.data,
    options.data?.products,
    workflows.data,
    product,
  );
  const own: OwnName = { name: ownName, domain: workspace.normalizedDomain };
  const hasWorkflows = rows.length > 0;
  const chipProduct = productChip({
    product,
    products,
    nameOf,
    hasWorkflows,
    runs: loaded ? context.data.counts.runs : 0,
  });
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <LinkChips
        chips={simulationChips({
          params,
          context: context.data,
          write,
          product: chipProduct,
        })}
      />
      {failed ? (
        <RequestError
          error={failed.error}
          presentation="blocking"
          retry={() => {
            void failed.refetch();
          }}
        />
      ) : null}
      {!loaded ? (
        failed ? null : (
          <AnalyticsSkeleton />
        )
      ) : context.data.counts.runs === 0 ? (
        <NoRuns />
      ) : (
        <>
          <Kpis
            report={report.data}
            hasWorkflows={hasWorkflows}
            showOrganicChoices={() => {
              if (cohort !== 'not_named') setCohort('not_named');
            }}
          />
          <AgentTable
            report={report.data}
            context={context.data}
            pairs={shownPairs(context.data, readAgentModels(params))}
          />
          <div data-tour="wins">
            <WhoWins
              report={report.data}
              context={context.data}
              own={own}
              cohort={cohort}
              setCohort={setCohort}
            />
          </div>
          <div data-tour="trend">
            <TrendCard
              report={report.data}
              context={context.data}
              pairs={shownPairs(context.data, readAgentModels(params))}
              hasWorkflows={hasWorkflows}
            />
          </div>
          <div data-tour="products">
            {hasWorkflows ? (
              <WorkflowTable
                rows={rows}
                report={report.data}
                products={products}
                product={product}
                nameOf={nameOf}
                setProduct={(key) =>
                  write({
                    product: key,
                    workflow: undefined,
                    scenario: undefined,
                  })
                }
              />
            ) : (
              <TopicTable topics={report.data.topicBreakdown} />
            )}
          </div>
        </>
      )}
    </div>
  );
}
