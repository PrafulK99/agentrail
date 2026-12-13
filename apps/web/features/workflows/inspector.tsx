'use client';
import { useTour } from '../tour/tour-context';
import { TourPending } from '../tour/tour-pending';
import { useLocationSearch } from '../../lib/url-state';
import {
  isGettingStartedKey,
  type Scenario,
  type SimulationSurface,
  type WorkflowDetail,
  type WorkflowSummary,
} from '@agentrail/contracts';
import {
  ChevronLeft,
  ChevronRight,
  Play,
  SlidersHorizontal,
} from 'lucide-react';
import { useChatPageRecord } from '../ask-agentrail/page-record';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { ButtonTooltip } from '@agentrail/ui/components/button-tooltip';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from '@agentrail/ui/components/tabs';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import { useEffect, useRef, useState } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { useWorkflow, useWorkflowOptions } from '../../api/workflows/queries';
import {
  useChangeWorkflowSurface,
  useRegenerateWorkflow,
} from '../../api/workflows/mutations';
import { toast } from '@agentrail/ui/components/sonner';
import { writeErrorMessage } from '../../lib/api-error-message';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { useReplaceSearchParams } from '../../lib/url-state';
import { WorkflowAsks } from './asks';
import { WorkflowDefinition } from './definition';
import { WorkflowResults } from './results';
import { LastAttempt } from './last-attempt';
import { surfaceName } from './workspace-list';
import { RowActions, type ActionRequest } from './workflow-actions';
import { RunNowDialog, type BulkRunAttempt } from './bulk-actions';
import { workflowCopy as copy } from './copy';

const DETAIL_TABS = ['asks', 'definition', 'results'] as const;

/**
 * The open workflow replaces the list. Previous and
 * next step through the list in its current order and filters; the URL
 * follows. A workflow the filters hide still opens, with no position.
 */
export function WorkflowDetailPage({
  workflowId,
  ordered,
  productName,
  request,
  others,
  scenarios,
  retainedRun,
  retainRun,
  onOpen,
  onClose,
  onSettings,
}: {
  workflowId: string;
  /** The list's rows in their current order; undefined until read. */
  ordered: readonly WorkflowSummary[] | undefined;
  productName: (key: string) => string;
  request: (action: ActionRequest) => void;
  /** The workspace's workflows, for the same job on its other surfaces. */
  others: readonly WorkflowSummary[];
  /** Every visible scenario, for Run now; undefined until read. */
  scenarios: readonly Scenario[] | undefined;
  retainedRun: BulkRunAttempt | undefined;
  retainRun: (attempt: BulkRunAttempt | undefined) => void;
  onOpen: (id: string) => void;
  onClose: () => void;
  onSettings: () => void;
}) {
  const detail = useRef<HTMLElement>(null);
  useEffect(() => {
    detail.current?.focus();
  }, [workflowId]);
  const at = ordered?.findIndex(({ id }) => id === workflowId) ?? -1;
  const previous = at > 0 ? ordered?.[at - 1] : undefined;
  const next = at >= 0 ? ordered?.[at + 1] : undefined;
  return (
    <section
      ref={detail}
      tabIndex={-1}
      aria-label={copy.inspect}
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" size="compact" onClick={onClose}>
          <ChevronLeft aria-hidden="true" />
          {copy.allWorkflows}
        </Button>
        {ordered !== undefined && at >= 0 ? (
          <div className="flex items-center gap-1">
            <span
              role="status"
              className="mr-3 font-numeric text-xs text-muted-foreground"
            >
              {copy.position(at + 1, ordered.length)}
            </span>
            <ButtonTooltip
              tooltip={copy.previousWorkflow}
              aria-label={copy.previousWorkflow}
              variant="outline"
              size="icon-sm"
              disabled={previous === undefined}
              onClick={() => previous && onOpen(previous.id)}
            >
              <ChevronLeft aria-hidden="true" />
            </ButtonTooltip>
            <ButtonTooltip
              tooltip={copy.nextWorkflow}
              aria-label={copy.nextWorkflow}
              variant="outline"
              size="icon-sm"
              disabled={next === undefined}
              onClick={() => next && onOpen(next.id)}
            >
              <ChevronRight aria-hidden="true" />
            </ButtonTooltip>
          </div>
        ) : null}
      </div>
      <WorkflowDetailPanel
        key={workflowId}
        workflowId={workflowId}
        productName={productName}
        request={request}
        others={others}
        scenarios={scenarios}
        retainedRun={retainedRun}
        retainRun={retainRun}
        onOpen={onOpen}
        onSettings={onSettings}
      />
    </section>
  );
}

function WorkflowDetailPanel({
  workflowId,
  productName,
  request,
  others,
  scenarios,
  retainedRun,
  retainRun,
  onOpen,
  onSettings,
}: {
  workflowId: string;
  productName: (key: string) => string;
  request: (action: ActionRequest) => void;
  others: readonly WorkflowSummary[];
  scenarios: readonly Scenario[] | undefined;
  retainedRun: BulkRunAttempt | undefined;
  retainRun: (attempt: BulkRunAttempt | undefined) => void;
  onOpen: (id: string) => void;
  onSettings: () => void;
}) {
  const { role } = useOrganization();
  const query = useWorkflow(workflowId);
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const target = useTour().target;
  const tourTab =
    target === 'definition'
      ? 'definition'
      : target === 'prompt'
        ? 'asks'
        : undefined;
  const tab =
    tourTab ??
    DETAIL_TABS.find((value) => value === params.get('detail')) ??
    'asks';
  const workflow = query.data;
  useChatPageRecord(
    workflow
      ? { kind: 'workflow', id: workflow.id, name: workflow.title }
      : null,
  );
  return (
    <>
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, copy.detailFailed)}
          {...(workflow ? { presentation: 'refresh' as const } : {})}
          retry={() => void query.refetch()}
        />
      ) : null}
      {!workflow && query.isPending ? (
        <TourPending>
          <LoadingSkeleton
            label={copy.loadingDefinition}
            presentation="summary"
          />
        </TourPending>
      ) : null}
      {workflow ? (
        <LoadedWorkflow
          workflow={workflow}
          productName={productName}
          sameJob={others.filter(
            (other) =>
              other.id !== workflow.id &&
              workflow.capabilityKey !== null &&
              other.productKey === workflow.productKey &&
              other.capabilityKey === workflow.capabilityKey,
          )}
          scenarios={scenarios?.filter(
            (scenario) => scenario.workflowId === workflow.id,
          )}
          retainedRun={retainedRun}
          retainRun={retainRun}
          onOpen={onOpen}
          onSettings={onSettings}
          admin={role === 'admin'}
          request={request}
          tab={tab}
          onTab={(value) =>
            replace({
              detail: value === 'asks' ? undefined : value,
              step: undefined,
            })
          }
        />
      ) : null}
    </>
  );
}

function LoadedWorkflow({
  workflow,
  productName,
  sameJob,
  scenarios,
  retainedRun,
  retainRun,
  onOpen,
  onSettings,
  admin,
  request,
  tab,
  onTab,
}: {
  workflow: WorkflowDetail;
  productName: (key: string) => string;
  sameJob: readonly WorkflowSummary[];
  /** This workflow's visible scenarios; undefined until read. */
  scenarios: readonly Scenario[] | undefined;
  retainedRun: BulkRunAttempt | undefined;
  retainRun: (attempt: BulkRunAttempt | undefined) => void;
  onOpen: (id: string) => void;
  onSettings: () => void;
  admin: boolean;
  request: (action: ActionRequest) => void;
  tab: (typeof DETAIL_TABS)[number];
  onTab: (value: string) => void;
}) {
  const [running, setRunning] = useState<Scenario | 'workflow'>();
  const outcome = workflow.versions.find(({ inUse }) => inUse)?.outcome;
  const scenarioCount = workflow.scenarios.filter(
    ({ heldOut }) => !heldOut,
  ).length;
  const selectedScenarios =
    running === 'workflow' ? scenarios : running && [running];
  return (
    <>
      <WorkflowHeader
        workflow={workflow}
        productName={productName}
        sameJob={sameJob}
        admin={admin}
        request={request}
        scenarioCount={scenarioCount}
        runnable={scenarios !== undefined}
        onRun={() => setRunning('workflow')}
        onSettings={onSettings}
        onOpen={onOpen}
      />
      <dl
        className={
          outcome
            ? 'grid grid-cols-1 rounded-md border border-[var(--color-border-soft)] bg-[var(--color-bg-soft)] sm:grid-cols-[1fr_2fr]'
            : 'flex flex-col rounded-md border border-[var(--color-border-soft)] bg-[var(--color-bg-soft)]'
        }
      >
        <div className="flex flex-col gap-1 px-4 py-3">
          <dt className="text-xs text-muted-foreground">
            {copy.lastAttemptBy}
          </dt>
          <dd>
            <LastAttempt workflow={workflow} />
          </dd>
        </div>
        {outcome ? (
          <div className="flex flex-col gap-1 border-t border-[var(--color-border-soft)] px-4 py-3 sm:border-t-0 sm:border-l">
            <dt className="text-xs text-muted-foreground">{copy.doneWhen}</dt>
            <dd className="text-sm">{outcome}</dd>
          </div>
        ) : null}
      </dl>
      <Tabs value={tab} onValueChange={onTab} className="min-w-0 gap-4">
        <TabsList
          layout="fill"
          aria-label={copy.detailTabs}
          className="border-b"
        >
          <TabsTrigger value="asks" count={scenarioCount}>
            {copy.asksTab}
          </TabsTrigger>
          <TabsTrigger value="definition">{copy.definition}</TabsTrigger>
          <TabsTrigger value="results">{copy.resultsTab}</TabsTrigger>
        </TabsList>
        <TabsContent value="asks" data-tour="prompt">
          <WorkflowAsks workflow={workflow} onRun={setRunning} />
        </TabsContent>
        <TabsContent value="definition" data-tour="definition">
          <WorkflowDefinition workflow={workflow} />
        </TabsContent>
        <TabsContent value="results">
          <WorkflowResults workflowId={workflow.id} />
        </TabsContent>
      </Tabs>
      {running && selectedScenarios ? (
        <RunNowDialog
          selection={
            running === 'workflow'
              ? { workflowIds: [workflow.id] }
              : { scenarioIds: [running.id] }
          }
          title={
            running === 'workflow'
              ? copy.workflowRunTitle
              : copy.scenarioRunTitle
          }
          description={null}
          pausedNote={
            workflow.paused || selectedScenarios.some(({ paused }) => paused)
              ? copy.pausedRunsOnce
              : null
          }
          scenarios={selectedScenarios}
          listScenarios={running === 'workflow'}
          retained={retainedRun}
          retain={retainRun}
          close={() => setRunning(undefined)}
        />
      ) : null}
    </>
  );
}

/**
 * Title and Paused badge; product, surface, how it starts and the same job
 * elsewhere; then Move to another surface (Admin), Run now, Try the job
 * again (Admin) and the row's menu.
 */
function WorkflowHeader({
  workflow,
  productName,
  sameJob,
  admin,
  request,
  scenarioCount,
  runnable,
  onRun,
  onSettings,
  onOpen,
}: {
  workflow: WorkflowDetail;
  productName: (key: string) => string;
  sameJob: readonly WorkflowSummary[];
  admin: boolean;
  request: (action: ActionRequest) => void;
  scenarioCount: number;
  /** Whether its scenarios are read, so Run now can count the runs. */
  runnable: boolean;
  onRun: () => void;
  onSettings: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold break-words">
            {workflow.title}
          </h1>
          {workflow.paused ? (
            <Badge variant="neutral">{copy.paused}</Badge>
          ) : null}
        </div>
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted-foreground">
          <span>{productName(workflow.productKey)}</span>
          {workflow.surface === null ? null : (
            <>
              <MetaSeparator />
              <span>{surfaceName(workflow.surface)}</span>
            </>
          )}
          {workflow.currentVersion ? (
            <>
              <MetaSeparator />
              <span>
                {copy.startsLabel}{' '}
                {copy.starts[workflow.currentVersion.productStart]}
              </span>
            </>
          ) : null}
          {sameJob.map((other) => (
            <span key={other.id}>
              <MetaSeparator />
              {copy.alsoOn}{' '}
              <button
                type="button"
                className="font-medium text-foreground underline-offset-2 hover:underline"
                onClick={() => onOpen(other.id)}
              >
                {surfaceName(other.surface)}
              </button>
            </span>
          ))}
          <MetaSeparator />
          <span>{copy.scenarioCount(scenarioCount)}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onSettings}>
          <SlidersHorizontal aria-hidden="true" />
          {copy.runSettings}
        </Button>
        {admin &&
        workflow.capabilityKey !== null &&
        !isGettingStartedKey(workflow.capabilityKey) &&
        workflow.surface ? (
          <MoveSurface
            workflow={workflow}
            surface={workflow.surface}
            sameJob={sameJob}
            onOpen={onOpen}
          />
        ) : null}
        <Button size="sm" disabled={!runnable} onClick={onRun}>
          <Play aria-hidden="true" />
          {copy.runNow}
        </Button>
        {admin &&
        workflow.capabilityKey !== null &&
        workflow.lastAttempt?.result !== 'done' ? (
          <TryAgain workflowId={workflow.id} />
        ) : null}
        <span className="ml-auto">
          <RowActions workflow={workflow} admin={admin} request={request} />
        </span>
      </div>
    </header>
  );
}

/**
 * Moving a workflow to another of its product's surfaces (decided
 * 2026-11-21). A surface where the job already has a workflow is not saved:
 * the form says so and links to that workflow.
 */
function MoveSurface({
  workflow,
  surface,
  sameJob,
  onOpen,
}: {
  workflow: WorkflowDetail;
  surface: SimulationSurface;
  sameJob: readonly WorkflowSummary[];
  onOpen: (id: string) => void;
}) {
  const options = useWorkflowOptions(undefined);
  const move = useChangeWorkflowSurface();
  const [taken, setTaken] = useState<WorkflowSummary>();
  const surfaces =
    options.data?.products.find(({ key }) => key === workflow.productKey)
      ?.surfaces ?? [];
  if (surfaces.length < 2) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <Select
        value={surface}
        disabled={move.isPending}
        onValueChange={(value) => {
          const next = surfaces.find((each) => each === value);
          if (next === undefined || next === surface) return;
          const existing = sameJob.find((other) => other.surface === next);
          setTaken(existing);
          if (existing !== undefined) return;
          move.mutate(
            { workflowId: workflow.id, surface: next },
            {
              onSuccess: () => toast.success(copy.moved(surfaceName(next))),
              onError: (error) => toast.error(writeErrorMessage(error)),
            },
          );
        }}
      >
        <SelectTrigger size="sm" aria-label={copy.moveSurface}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {surfaces.map((each) => (
            <SelectItem key={each} value={each}>
              {sameJob.some((other) => other.surface === each)
                ? copy.surfaceTaken(surfaceName(each))
                : surfaceName(each)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {taken ? (
        <p className="text-xs text-muted-foreground">
          {copy.alreadyOn(surfaceName(taken.surface))}{' '}
          <button
            type="button"
            className="font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => onOpen(taken.id)}
          >
            {copy.openThatOne}
          </button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Try the job again", beside any last attempt but "Did the job" (decided
 * 2026-11-21): asks Agentrail for a new attempt; the steps are rewritten
 * only if it finds more.
 */
function TryAgain({ workflowId }: { workflowId: string }) {
  const regenerate = useRegenerateWorkflow();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={regenerate.isPending}
      onClick={() =>
        regenerate.mutate(workflowId, {
          onSuccess: () => toast.success(copy.tryAgainRequested),
          onError: (error) => toast.error(writeErrorMessage(error)),
        })
      }
    >
      {copy.tryAgain}
    </Button>
  );
}
