'use client';

import { PageSample } from '../tour/page-sample';
import { TourPending } from '../tour/tour-pending';
import { productTourSampleIdPrefix } from '@agentrail/contracts';
import { useTour } from '../tour/tour-context';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useChatPageRecord } from '../ask-agentrail/page-record';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocationSearch } from '../../lib/url-state';
import {
  ChevronDown,
  ChevronLeft,
  Download,
  File,
  Globe,
  MessageSquare,
  RotateCcw,
  Route,
  SquareCheckBig,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react';
import {
  simulationRenderedKindSchema,
  type SimulationRunHeader,
  type SimulationJourneyStep,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { ApiError } from '../../api/errors';
import {
  useRunAttempts,
  useRunDiff,
  useRunHeader,
  useRunJourney,
  useRunLogPages,
  useRunNetworkPages,
} from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { useReplaceSearchParams } from '../../lib/url-state';
import { AgentLogo } from '../simulations/agent-logo';
import {
  executionDetailCopy as copy,
  executionResultsCopy,
  journeyCopy,
  runAgainCopy,
} from './copy';
import { usageFacts } from './usage';
import { ExecutionResults } from './execution-results';
import { ExecutionFiles } from './execution-files';
import { ExecutionJourney } from './execution-journey';
import { ExecutionLive } from './execution-live';
import { isLiveAttempt } from './live-attempt';
import { ExecutionLogs } from './execution-logs';
import { ExecutionNetwork } from './execution-network';
import { ExecutionStartup } from './execution-startup';
import { ExecutionSummary, type Attempt } from './execution-summary';
import { STATUS_OF_ENDING, StatusBadge } from './status-badge';
import { contactedHosts } from './network-summary';
import { durationOf, agentLabel } from './format';
import { RunAgainDialog } from './run-again-dialog';
import { useDownloadCode } from './use-execution-actions';
import { ACTIVITY_KINDS, WebActivity } from './web-activity';
import { readFailure } from '../../lib/api-error-message';

export function ExecutionScreen({ runId }: { runId: string }) {
  const router = useRouter();
  const sampleRecord = runId.startsWith(productTourSampleIdPrefix);
  return (
    <PageSample
      pending={false}
      empty={sampleRecord}
      sampleRecord={sampleRecord}
      exitHref={sampleRecord ? routes.executions : undefined}
      onExit={() => router.replace(routes.executions)}
    >
      <ExecutionScreenContent runId={runId} />
    </PageSample>
  );
}

function ExecutionScreenContent({ runId }: { runId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    // Fills the shell's scroller, and grows with a tab taller than it, so
    // the scroller's bottom space (clear of Ask Coon) comes after the last
    // content.
    <div
      key={`${organization.id}:${workspace.id}`}
      className="flex w-full min-w-0 flex-1 flex-col gap-4"
    >
      <StoredExecution runId={runId} />
    </div>
  );
}

function StoredExecution({ runId }: { runId: string }) {
  const header = useRunHeader(runId);
  useChatPageRecord(
    header.data
      ? {
          kind: 'run',
          id: header.data.runId,
          name: header.data.agent + ' · ' + header.data.model,
        }
      : null,
  );
  if (header.isPending)
    return (
      <TourPending>
        <PageLoading label={copy.loading} presentation="summary" />
      </TourPending>
    );
  if (hasBlockingQueryError(header) || !header.data) {
    // The API refuses an id that is not an id at all (400) and finds nothing
    // for one that names no record here (404): either way there is nothing
    // to retry, and the API's own words say which.
    const missing =
      header.error instanceof ApiError &&
      (header.error.status === 400 || header.error.status === 404);
    // Centred in the page, the sidebar still there to go anywhere else.
    return (
      <div className="flex flex-1 flex-col justify-center">
        <RequestError
          error={header.error}
          message={readFailure(header.error, copy.unavailable)}
          presentation="blocking"
          {...(missing ? {} : { retry: () => void header.refetch() })}
        />
      </div>
    );
  }
  return (
    <ExecutionPage
      header={header.data}
      refreshError={header.isError ? header.error : undefined}
      retry={() => void header.refetch()}
    />
  );
}

const RECORD_TABS = ['results', 'journey', 'logs', 'files', 'network'] as const;

// The chosen attempt, the tab, the log's kinds and whether it shows the
// network live in the URL, so a view of an earlier attempt can be shared.
function useRecordView() {
  const params = useLocationSearch();
  const replaceParams = useReplaceSearchParams();
  const attempt = useMemo(() => {
    const value = Number(params.get('attempt'));
    return Number.isInteger(value) && value > 0 ? value : undefined;
  }, [params]);
  // A kind the log would refuse is ignored rather than sent, as the list
  // ignores a filter it would refuse.
  const kinds = useMemo(() => {
    const known = (params.get('kinds') ?? '').split(',').flatMap((kind) => {
      const parsed = simulationRenderedKindSchema.safeParse(kind);
      return parsed.success ? [parsed.data] : [];
    });
    return known.length > 0 ? known : undefined;
  }, [params]);
  const changeAttempt = useCallback(
    (next: number) =>
      replaceParams({ attempt: String(next), kinds: undefined }),
    [replaceParams],
  );
  const changeKinds = useCallback(
    (next: readonly string[] | undefined) =>
      replaceParams({ kinds: next?.join(',') }),
    [replaceParams],
  );
  // A step a link named, shown in the log once it is loaded.
  const step = useMemo(() => {
    const value = Number(params.get('step'));
    return params.get('step') !== null && Number.isInteger(value) && value >= 0
      ? value
      : undefined;
  }, [params]);
  const network = params.get('network') === '1';
  const changeNetwork = useCallback(
    (shown: boolean) => replaceParams({ network: shown ? '1' : undefined }),
    [replaceParams],
  );
  // The tab shown, so a link (a journey list row) can open `?tab=journey`.
  // A linked step opens the log.
  const tab =
    RECORD_TABS.find((value) => value === params.get('tab')) ??
    (step === undefined ? 'results' : 'logs');
  const changeTab = useCallback(
    (next: string) =>
      replaceParams({ tab: next === 'results' ? undefined : next }),
    [replaceParams],
  );
  return {
    attempt,
    kinds,
    network,
    step,
    tab,
    changeTab,
    changeAttempt,
    changeKinds,
    changeNetwork,
    openStep: (seq: number) =>
      replaceParams({
        step: String(seq),
        kinds: simulationRenderedKindSchema.options.join(','),
      }),
  };
}

function ExecutionPage({
  header,
  refreshError,
  retry,
}: {
  header: SimulationRunHeader;
  refreshError: unknown;
  retry: () => void;
}) {
  const view = useRecordView();
  const going = header.execution.state !== 'ended';
  const attempts = useRunAttempts(header.runId, going);
  // Every read names the attempt shown, so a retry that lands between two
  // reads cannot put another attempt's record under this one.
  const shown = view.attempt ?? header.execution.attempt ?? undefined;
  const selected = attempts.data?.find((one) => one.attempt === shown);
  const live = isLiveAttempt(header.execution, shown);
  const diff = useRunDiff(header.runId, shown, !live);
  const code = useDownloadCode(header.runId);
  const tab = tourTabOf(useTour().target) ?? view.tab;
  const setTab = view.changeTab;
  // An attempt whose agent never started has no code changes to download.
  const download =
    selected?.endedAt && selected.ending !== 'could_not_start' ? (
      <Button
        type="button"
        variant="primary"
        className="px-4"
        disabled={code.pending}
        onClick={() => code.download(shown)}
      >
        <Download aria-hidden="true" />
        {code.pending ? copy.downloading : copy.download}
      </Button>
    ) : null;
  const logVisible = live || tab === 'logs';
  // The shell scroller is shared with the list. Open at the title and let
  // the terminal handle scrolling to a linked log line.
  useEffect(() => {
    if (!logVisible && view.step !== undefined) return;
    document.getElementById('main-content')?.scrollTo(0, 0);
  }, [header.runId, view.step, logVisible]);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link
        href={routes.executions}
        className="inline-flex w-fit shrink-0 items-center gap-1.5 text-[13px] font-medium text-[var(--color-text-muted-strong)] hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-3.5" />
        {copy.allExecutions}
      </Link>
      <RunHeader header={header} attempt={selected} download={download} />
      {refreshError ? (
        <RequestError
          error={refreshError}
          message={readFailure(refreshError, copy.refreshFailed)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      <details className="group min-w-0 shrink-0 rounded-md border bg-card">
        <summary className="flex cursor-pointer items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
          <MessageSquare aria-hidden="true" className="size-3.5 shrink-0" />
          <span>{copy.prompt}</span>
          <span className="ml-2 min-w-0 flex-1 truncate group-open:invisible">
            {header.promptText}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 group-open:rotate-180"
          />
        </summary>
        <div className="flex items-start gap-2 border-t px-4 py-3">
          <p className="min-w-0 flex-1 text-sm break-words whitespace-pre-wrap">
            {header.promptText}
          </p>
          <CopyButton
            value={header.promptText}
            labels={copy.copyPrompt}
            labeled={{
              text: copy.copyPrompt.action,
              variant: 'ghost',
              size: 'compact',
            }}
          />
        </div>
      </details>
      {live || (tab !== 'results' && (attempts.data?.length ?? 0) > 1) ? (
        <div className="shrink-0 overflow-hidden rounded-md border bg-card">
          <ExecutionSummary
            header={header}
            attempts={attempts}
            shown={shown}
            onSelect={view.changeAttempt}
          />
        </div>
      ) : null}
      {live ? (
        <ExecutionLive header={header} />
      ) : (
        <StoredRecord
          header={header}
          view={view}
          tab={tab}
          onTabChange={setTab}
          attempt={selected}
          shown={shown}
          diff={diff}
          download={download}
          details={
            <ExecutionSummary
              header={header}
              attempts={attempts}
              shown={shown}
              onSelect={view.changeAttempt}
              presentation="card"
            />
          }
        />
      )}
    </div>
  );
}

/**
 * The agent's logo, "{Agent} run", its status, compact metadata line
 * (model and duration), and Run again (while its scenario still exists) and
 * Download code.
 */
function RunHeader({
  header,
  attempt,
  download,
}: {
  header: SimulationRunHeader;
  attempt: Attempt | undefined;
  download: ReactNode;
}) {
  const [runningAgain, setRunningAgain] = useState(false);
  const duration =
    attempt?.startedAt && attempt.endedAt
      ? durationOf(attempt.startedAt, attempt.endedAt)
      : null;
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-start gap-2">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-[var(--color-border-button)] bg-card">
          <AgentLogo
            agent={header.agent}
            provider={header.provider}
            className="size-5"
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="text-xl font-semibold">
              {copy.session(agentLabel(header.agent))}
            </h1>
            <AttemptState
              claimed={header.execution.attempt !== null}
              attempt={attempt}
            />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13px] leading-5 text-muted-foreground">
            <span className="truncate font-mono">{header.model}</span>
            {duration ? (
              <>
                <MetaSeparator />
                <span className="tabular-nums">{duration}</span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 self-center">
          {header.scenarioId === null ? null : (
            <Button
              type="button"
              variant="secondary"
              onClick={() => setRunningAgain(true)}
            >
              <RotateCcw aria-hidden="true" />
              {runAgainCopy.open}
            </Button>
          )}
          {download}
        </div>
      </div>
      {runningAgain && header.scenarioId !== null ? (
        <RunAgainDialog
          scenarioId={header.scenarioId}
          agentModelId={header.agentModelId}
          close={() => setRunningAgain(false)}
        />
      ) : null}
    </>
  );
}

// An ended attempt's record: its journey, its log, or how far it got when it
// could not start, its changed files, and its web activity.
function StoredRecord({
  header,
  view,
  tab,
  onTabChange,
  attempt,
  shown,
  diff,
  download,
  details,
}: {
  header: SimulationRunHeader;
  view: ReturnType<typeof useRecordView>;
  tab: string;
  onTabChange: (tab: string) => void;
  attempt: Attempt | undefined;
  shown: number | undefined;
  diff: ReturnType<typeof useRunDiff>;
  download: ReactNode;
  details: ReactNode;
}) {
  const metrics = resultMetrics(header, attempt, shown);
  const counts = useRecordCounts(header.runId, shown);
  const journey = counts.journeyQuery.data;
  const steps =
    journey && !('unavailable' in journey)
      ? journey.stages.flatMap((stage) =>
          stage.entries.flatMap((entry) => entry.steps),
        )
      : null;
  const finalAnswer = steps?.findLast(
    (step) => step.action === 'final_answer' && step.input.trim() !== '',
  );
  const metricValues = journeyMetrics(metrics, steps);
  const activity = (
    <WebActivity
      presentation={tab === 'results' ? 'stack' : 'rail'}
      runId={header.runId}
      attempt={shown}
      onViewAll={() => {
        onTabChange('logs');
        view.changeKinds(ACTIVITY_KINDS);
      }}
    />
  );
  return (
    <Tabs value={tab} onValueChange={onTabChange} className="min-w-0 gap-4">
      <TabsList
        size="lg"
        className="w-full justify-start gap-1 border-b border-[var(--color-border-subtle)]"
      >
        <RecordTab
          value="results"
          icon={SquareCheckBig}
          label={copy.tabs.result}
        />
        <RecordTab
          value="journey"
          icon={Route}
          label={copy.tabs.journey}
          count={counts.journey}
        />
        <RecordTab
          value="logs"
          icon={SquareTerminal}
          label={copy.tabs.logs}
          count={counts.logs}
        />
        <RecordTab
          value="files"
          icon={File}
          label={copy.tabs.files}
          count={diff.data ? diff.data.files.length : undefined}
        />
        <RecordTab
          value="network"
          icon={Globe}
          label={copy.tabs.network}
          count={counts.network}
        />
      </TabsList>
      <TabsContent
        value="results"
        data-tour="judge"
        className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(14rem,28%)]"
      >
        <div className="flex min-w-0 flex-col gap-4">
          {finalAnswer ? (
            <section className="flex flex-col gap-2 rounded-md border bg-card p-4">
              <h2 className="text-sm font-semibold">
                {executionResultsCopy.finalAnswer}
              </h2>
              <p className="text-sm break-words whitespace-pre-wrap">
                {finalAnswer.input}
              </p>
              <Button
                variant="link"
                className="self-start px-0"
                onClick={() => {
                  view.openStep(finalAnswer.seq);
                  onTabChange('logs');
                }}
              >
                {executionResultsCopy.openRunLog}
              </Button>
            </section>
          ) : null}
          <ExecutionResults
            runId={header.runId}
            attempt={shown}
            agent={agentLabel(header.agent)}
            stoppedCause={
              attempt?.ending && attempt.ending !== 'finished'
                ? attempt.cause
                : null
            }
            {...metrics}
            onOpenEvidence={(seq) => {
              view.openStep(seq);
              onTabChange('logs');
            }}
            onOpenTab={onTabChange}
          />
          {activity}
        </div>
        <aside className="min-w-0 rounded-md border bg-card">
          <h2 className="border-b px-4 py-2.5 text-sm font-semibold">
            {copy.runDetails}
          </h2>
          {details}
        </aside>
      </TabsContent>
      <TabsContent value="journey" data-tour="failedStep">
        <dl className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-3 lg:grid-cols-6">
          {copy.journeyMetrics.map((label, index) => (
            <div key={label} className="min-w-0 bg-card px-3 py-2.5">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-sm font-semibold tabular-nums">
                {metricValues[index] ?? '—'}
              </dd>
            </div>
          ))}
        </dl>
        <ExecutionJourney
          header={header}
          journey={counts.journeyQuery}
          duration={metrics.duration}
          onOpenLog={() => onTabChange('logs')}
        />
      </TabsContent>
      <TabsContent
        value="logs"
        data-tour="recording"
        className="flex flex-col items-start gap-4 xl:flex-row"
      >
        <div className="w-full min-w-0 flex-1">
          {attempt?.ending === 'could_not_start' ? (
            <ExecutionStartup attempt={attempt} />
          ) : (
            <ExecutionLogs
              header={header}
              attempt={shown}
              kinds={view.kinds}
              onKindsChange={view.changeKinds}
              network={view.network}
              onNetworkChange={view.changeNetwork}
              step={view.step}
            />
          )}
        </div>
        {activity}
      </TabsContent>
      <TabsContent value="files">
        <ExecutionFiles
          runId={header.runId}
          attempt={shown}
          diff={diff}
          download={download}
        />
      </TabsContent>
      <TabsContent
        value="network"
        className="flex flex-col items-start gap-4 xl:flex-row"
      >
        <div className="w-full min-w-0 flex-1">
          <ExecutionNetwork
            runId={header.runId}
            attempt={shown}
            {...(typeof attempt?.usage.providerCalls === 'number'
              ? { modelCalls: attempt.usage.providerCalls }
              : {})}
          />
        </div>
        {activity}
      </TabsContent>
    </Tabs>
  );
}

// The tab a tour step needs open, over the one the URL names.
const TOUR_TABS = new Map([
  ['failedStep', 'journey'],
  ['judge', 'results'],
  ['recording', 'logs'],
]);

function tourTabOf(target: string | undefined) {
  return target === undefined ? undefined : TOUR_TABS.get(target);
}

// A selected earlier attempt must never borrow usage or duration from the current one.
function resultMetrics(
  header: SimulationRunHeader,
  attempt: Attempt | undefined,
  shown: number | undefined,
) {
  const current = shown === header.execution.attempt;
  const recordUsage = attempt?.usage ?? (current ? header.usage : null);
  const usage = recordUsage ? usageFacts(recordUsage) : null;
  const tokens = usage?.tokens;
  const startedAt =
    attempt?.startedAt ?? (current ? header.execution.startedAt : null);
  const endedAt =
    attempt?.endedAt ?? (current ? header.execution.endedAt : null);
  return {
    tokens: tokens ? copy.tokensSpent(tokens.in, tokens.out) : null,
    cost: usage?.cost ?? null,
    calls: usage?.calls ?? null,
    duration: startedAt && endedAt ? durationOf(startedAt, endedAt) : null,
  };
}

function journeyMetrics(
  metrics: ReturnType<typeof resultMetrics>,
  steps: SimulationJourneyStep[] | null,
) {
  return [
    metrics.duration,
    metrics.cost,
    metrics.tokens,
    metrics.calls,
    steps?.reduce(
      (total, step) => total + (step.tool === null ? 0 : step.count),
      0,
    ),
    steps?.filter((step) => step.failed).length,
  ];
}

function useRecordCounts(runId: string, attempt: number | undefined) {
  const journeyQuery = useRunJourney(runId, attempt, true);
  const logs = useRunLogPages(runId, attempt, undefined);
  const network = useRunNetworkPages(runId, attempt);
  const logPage = logs.data?.pages[0];
  const networkRows = (network.data?.pages ?? []).flatMap((page) =>
    'unavailable' in page ? [] : page.rows,
  );
  const firstNetwork = network.data?.pages[0];
  return {
    journeyQuery,
    journey:
      journeyQuery.data && !('unavailable' in journeyQuery.data)
        ? journeyQuery.data.steps
        : undefined,
    logs:
      logPage && 'counts' in logPage && logPage.counts
        ? logPage.counts.all
        : undefined,
    network:
      firstNetwork && !('unavailable' in firstNetwork)
        ? contactedHosts(networkRows)
        : undefined,
  };
}

function RecordTab({
  value,
  icon: Icon,
  label,
  count,
}: {
  value: string;
  icon: LucideIcon;
  label: string;
  count?: number | undefined;
}) {
  return (
    <TabsTrigger
      value={value}
      className="group flex-1"
      aria-label={
        count === undefined ? undefined : copy.tabs.count(label, count)
      }
    >
      <Icon aria-hidden="true" />
      {label}
      {count === undefined ? null : (
        <span className="font-numeric text-xs leading-4 font-medium text-[var(--color-text-tertiary)] tabular-nums">
          {count}
        </span>
      )}
    </TabsTrigger>
  );
}

// How the attempt shown went: green "• Done" when finished, status badge otherwise.
function AttemptState({
  claimed,
  attempt,
}: {
  claimed: boolean;
  attempt: Attempt | undefined;
}) {
  if (!claimed) return <StatusBadge status="waiting" />;
  if (!attempt) return null;
  if (attempt.ending === 'finished')
    return <StatusPill tone="success">{journeyCopy.detail.done}</StatusPill>;
  if (attempt.ending === null) return <StatusBadge status="running" />;
  return <StatusBadge status={STATUS_OF_ENDING[attempt.ending]} />;
}
