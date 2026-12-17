'use client';
import { productTourSampleIdPrefix } from '@agentrail/contracts';
import { PageSample } from '../tour/page-sample';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import type {
  Scenario,
  ScenarioOptions,
  WorkflowSummary,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { HoldOpen } from '@agentrail/ui/components/held-open';
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from '@agentrail/ui/components/tabs';
import { LoadingSkeleton } from '@agentrail/ui/components/loading-skeleton';
import {
  useAllWorkflows,
  useWorkflowOptions,
} from '../../api/workflows/queries';
import {
  useAllScenarios,
  useScenarioOptions,
} from '../../api/scenarios/queries';
import { RequestError } from '../../components/feedback/request-error';
import { ShellTopBarActions } from '../../components/layout/top-bar-actions';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { agentLabel } from '../executions/format';
import { RunSettingsDialog } from '../executions/run-settings-dialog';
import { ScenarioForm } from '../scenarios/scenario-form';
import { StageNotice } from '../setup/stage-notice';
import { UnassignedAsks } from './unassigned-asks';
import { runningScenarioCounts, scheduledScenarios } from './list-model';
import { workflowCopy as copy } from './copy';
import { WorkflowDetailPage } from './inspector';
import { AddWorkflowDialog } from './add-workflow-dialog';
import { WorkflowDialog } from './workflow-dialog';
import {
  useWorkflowListView,
  WorkflowList,
  type WorkflowAgent,
} from './workspace-list';
import { ActionConfirm, type ActionRequest } from './workflow-actions';
import {
  withoutUnconfirmed,
  WorkflowBulkBar,
  type BulkRunAttempt,
} from './bulk-actions';

export function WorkflowsScreen() {
  const selected = useLocationSearch().get('workflow');
  const sampleRecord = selected?.startsWith(productTourSampleIdPrefix) === true;
  return (
    <WorkflowsLibraryPage
      sampleRecord={sampleRecord}
      liveRecord={selected !== null && !sampleRecord}
    />
  );
}

function WorkflowsLibraryPage({
  sampleRecord,
  liveRecord,
}: {
  sampleRecord: boolean;
  liveRecord: boolean;
}) {
  const router = useRouter();
  const real = useAllWorkflows();
  const scenarios = useAllScenarios();
  const workflows = real.data;
  const scenarioList = scenarios.data;
  const hasReal =
    (workflows?.length ?? 0) > 0 || (scenarioList?.length ?? 0) > 0;
  const empty =
    workflows !== undefined && scenarioList !== undefined && !hasReal;
  return (
    <PageSample
      pending={
        !liveRecord && !hasReal && (real.isPending || scenarios.isPending)
      }
      sampleRecord={sampleRecord}
      empty={!liveRecord && empty}
      exitHref={sampleRecord ? routes.workflows : undefined}
      onExit={() => router.replace(routes.workflows)}
    >
      <WorkflowsScreenContent />
    </PageSample>
  );
}

function WorkflowsScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-5"
    >
      <Suspense
        fallback={<LoadingSkeleton label={copy.loading} presentation="table" />}
      >
        <WorkflowsPanel />
      </Suspense>
    </div>
  );
}

function WorkflowsPanel() {
  const { role } = useOrganization();
  const admin = role === 'admin';
  const [created, setCreated] = useState<string>();
  const all = useAllWorkflows(created);
  const options = useWorkflowOptions(undefined);
  const scenarios = useAllScenarios();
  const scenarioOptions = useScenarioOptions();
  const listView = useWorkflowListView(options.data?.products ?? []);
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  // Adding starts with one sentence; the full definition is one link away.
  const [creating, setCreating] = useState<'sentence' | 'definition' | null>(
    null,
  );
  const [addingScenario, setAddingScenario] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [action, setAction] = useState<ActionRequest>();
  // Workflows whose archive answer was lost: they may be archived, so no
  // later confirmation sends them again. A page refresh shows what happened.
  const [unconfirmedIds, setUnconfirmedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const confirming = confirmable(action, unconfirmedIds);
  // A Run now batch whose answer was lost, kept past the dialog so it is
  // only ever sent again with its own key.
  const [retainedRun, setRetainedRun] = useState<BulkRunAttempt>();
  const opener = useRef<HTMLElement | null>(null);
  const rows = all.data;
  const selected = params.get('workflow');
  const listHeading = useRef<HTMLHeadingElement>(null);
  const wasInDetail = useRef(false);
  useEffect(() => {
    if (selected === null && wasInDetail.current) listHeading.current?.focus();
    wasInDetail.current = selected !== null;
  }, [selected]);
  const view = params.get('view') === 'standalone' ? 'standalone' : 'workflows';
  const nameOf = (key: string) =>
    options.data?.products.find((product) => product.key === key)?.name ?? key;
  // Held-out scenarios are neither shown nor counted.
  const running = scenarios.data?.filter((scenario) => !scenario.heldOut);
  const standalone =
    running?.filter((scenario) => scenario.workflowId === null) ?? [];
  const counts = running ? runningScenarioCounts(running) : undefined;
  const agentsOf = (workflowId: string) =>
    agentsFor(workflowId, running ?? [], scenarioOptions.data);
  const create = (source: HTMLElement | null) => {
    opener.current = source;
    setCreating('sentence');
  };
  const open = (id: string) =>
    replace({
      workflow: id,
      view: undefined,
      detail: undefined,
      step: undefined,
    });
  return (
    <>
      <PanelReadErrors
        options={options}
        scenarios={scenarios}
        scenarioOptions={scenarioOptions}
      />
      {selected === null ? (
        <>
          <StageNotice page="generation" />
          <h1 ref={listHeading} tabIndex={-1} className="sr-only">
            {copy.title}
          </h1>
          <WorkflowsTopBar
            admin={admin}
            view={view}
            onSettings={() => setSettingsOpen(true)}
            onCreate={create}
            onAddScenario={() => setAddingScenario(true)}
          />
          {role === 'member' ? (
            <p className="text-sm text-muted-foreground">{copy.readOnly}</p>
          ) : null}
          <Tabs
            value={view}
            className="gap-4"
            onValueChange={(value) => {
              // The other tab's rows are out of sight, so its selection goes.
              setSelectedIds(new Set());
              replace({ view: value === 'standalone' ? value : undefined });
            }}
          >
            <TabsList
              layout="fill"
              data-tour="readiness"
              aria-label={copy.view}
              className="border-b"
            >
              <TabsTrigger value="workflows">
                {copy.workflowTests}
                <TabCount count={rows?.length} />
              </TabsTrigger>
              <TabsTrigger value="standalone">
                {copy.standaloneAsks}
                <TabCount
                  count={scenarios.data ? standalone.length : undefined}
                />
              </TabsTrigger>
            </TabsList>
            <TabsContent
              value="workflows"
              className="flex min-w-0 flex-col gap-4"
            >
              <WorkflowList
                view={listView}
                scenarioCountOf={(id) =>
                  counts === undefined ? undefined : (counts.get(id) ?? 0)
                }
                nameOf={nameOf}
                admin={admin}
                selectedIds={selectedIds}
                setSelected={(ids, checked) =>
                  setSelectedIds((previous) => {
                    const next = new Set(previous);
                    for (const id of ids) {
                      if (checked) next.add(id);
                      else next.delete(id);
                    }
                    return next;
                  })
                }
                clearSelected={() => setSelectedIds(new Set())}
                bulkBar={(chosen) => (
                  <WorkflowBulkBar
                    selected={chosen}
                    scenarios={running?.filter(
                      (scenario) =>
                        scenario.workflowId !== null &&
                        chosen.some(({ id }) => id === scenario.workflowId),
                    )}
                    agentModels={scenarioOptions.data?.agentModels}
                    admin={admin}
                    retainedRun={retainedRun}
                    retainRun={setRetainedRun}
                    clear={() => setSelectedIds(new Set())}
                    archive={() =>
                      setAction({ kind: 'archive', workflows: chosen })
                    }
                  />
                )}
                onOpen={open}
                onCreate={() => create(null)}
                agentsOf={agentsOf}
                request={setAction}
              />
            </TabsContent>
            <TabsContent value="standalone">
              <UnassignedAsks
                admin={admin}
                onAdd={() => setAddingScenario(true)}
              />
            </TabsContent>
          </Tabs>
        </>
      ) : (
        <WorkflowDetailPage
          workflowId={selected}
          ordered={listView.ordered}
          productName={nameOf}
          request={setAction}
          others={rows ?? []}
          scenarios={running}
          retainedRun={retainedRun}
          retainRun={setRetainedRun}
          onOpen={open}
          onSettings={() => setSettingsOpen(true)}
          onClose={() =>
            replace({ workflow: undefined, detail: undefined, step: undefined })
          }
        />
      )}
      <ActionConfirm
        action={confirming.action}
        leftOut={confirming.leftOut}
        close={() => setAction(undefined)}
        done={() => {
          setAction(undefined);
          setSelectedIds(new Set());
        }}
        narrow={(failed, settledIds, unconfirmed) => {
          setAction(failed);
          setUnconfirmedIds(
            (previous) => new Set([...previous, ...unconfirmed]),
          );
          setSelectedIds((previous) => {
            const next = new Set(previous);
            for (const id of settledIds) next.delete(id);
            return next;
          });
        }}
      />
      <AddWorkflowDialog
        open={creating === 'sentence'}
        onClose={() => setCreating(null)}
        onFullDefinition={() => setCreating('definition')}
        // The workflows added in a sentence are listed at once, as goals; the
        // first new one is opened so the person sees its attempt start.
        onAdded={({ items }) => {
          const workflow = (items.find(({ added }) => added) ?? items[0])
            ?.workflow;
          setCreating(null);
          if (workflow === undefined) return;
          setCreated(workflow.id);
          open(workflow.id);
        }}
      />
      <HoldOpen open={creating === 'definition'}>
        <WorkflowDialog
          open={creating === 'definition'}
          restoreFocus={() => opener.current?.focus()}
          workflow={undefined}
          onClose={() => setCreating(null)}
          onSaved={(workflow) => {
            setCreating(null);
            setCreated(workflow.id);
          }}
        />
      </HoldOpen>
      <HoldOpen open={addingScenario}>
        <ScenarioForm
          open={addingScenario}
          scenarioId={undefined}
          onClose={() => setAddingScenario(false)}
        />
      </HoldOpen>
      {settingsOpen ? (
        <RunSettingsDialog
          open
          {...runSettingsCounts(rows, scenarios.data, scenarioOptions.data)}
          onOpenChange={(next) => {
            if (!next) setSettingsOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

/** The top bar's actions: Run settings, and Create workflow or Add scenario for an Admin. */
function WorkflowsTopBar({
  admin,
  view,
  onSettings,
  onCreate,
  onAddScenario,
}: {
  admin: boolean;
  view: 'workflows' | 'standalone';
  onSettings: () => void;
  onCreate: (source: HTMLElement) => void;
  onAddScenario: () => void;
}) {
  return (
    <ShellTopBarActions>
      <Button variant="secondary" size="sm" onClick={onSettings}>
        {copy.runSettings}
      </Button>
      {admin && view === 'workflows' ? (
        <Button size="sm" onClick={(event) => onCreate(event.currentTarget)}>
          <Plus aria-hidden="true" />
          {copy.create}
        </Button>
      ) : null}
      {admin && view === 'standalone' ? (
        <Button size="sm" onClick={onAddScenario}>
          <Plus aria-hidden="true" />
          {copy.addStandalone}
        </Button>
      ) : null}
    </ShellTopBarActions>
  );
}

/** The page's supporting reads that failed, each with its own sentence and a retry. */
function PanelReadErrors({
  options,
  scenarios,
  scenarioOptions,
}: {
  options: ReturnType<typeof useWorkflowOptions>;
  scenarios: ReturnType<typeof useAllScenarios>;
  scenarioOptions: ReturnType<typeof useScenarioOptions>;
}) {
  return (
    <>
      {options.isError ? (
        <RequestError
          error={options.error}
          message={readFailure(options.error, copy.optionsFailed)}
          retry={() => void options.refetch()}
        />
      ) : null}
      {scenarios.isError ? (
        <RequestError
          error={scenarios.error}
          message={readFailure(scenarios.error, copy.scenariosFailed)}
          retry={() => void scenarios.refetch()}
        />
      ) : null}
      {scenarioOptions.isError ? (
        <RequestError
          error={scenarioOptions.error}
          message={readFailure(scenarioOptions.error, copy.agentsFailed)}
          retry={() => void scenarioOptions.refetch()}
        />
      ) : null}
    </>
  );
}

function TabCount({ count }: { count: number | undefined }) {
  if (count === undefined) return null;
  return <CountBadge>{count}</CountBadge>;
}

function agentsFor(
  workflowId: string,
  scenarios: readonly Scenario[],
  options: ScenarioOptions | undefined,
): WorkflowAgent[] {
  const seen = new Set<string>();
  const agents: WorkflowAgent[] = [];
  for (const scenario of scenarios) {
    if (scenario.workflowId !== workflowId) continue;
    for (const id of scenario.agentModelIds) {
      const pair = options?.agentModels.find((item) => item.id === id);
      if (!pair || seen.has(pair.agent)) continue;
      seen.add(pair.agent);
      agents.push({
        id: pair.agent,
        agent: pair.agent,
        provider: pair.model,
        label: agentLabel(pair.agent),
      });
    }
  }
  return agents;
}

/** The action as its confirmation sends it: unconfirmed workflows left out. */
function confirmable(
  action: ActionRequest | undefined,
  unconfirmedIds: ReadonlySet<string>,
): { action: ActionRequest | undefined; leftOut: number } {
  const { kept, leftOut } = withoutUnconfirmed(
    action?.workflows,
    unconfirmedIds,
  );
  return {
    action: action && kept ? { kind: action.kind, workflows: kept } : undefined,
    leftOut,
  };
}

/**
 * Run settings estimates from what scheduled runs pick up: a paused workflow
 * or scenario, or a held-out one, adds nothing. It needs both reads: without
 * the workflows, a paused workflow's scenarios would count, so until both
 * are read there is no estimate.
 */
function runSettingsCounts(
  workflows: readonly WorkflowSummary[] | undefined,
  scenarios: readonly Scenario[] | undefined,
  options: ScenarioOptions | undefined,
): { prompts?: number; agents?: number } {
  if (workflows === undefined || scenarios === undefined) return {};
  const scheduled = scheduledScenarios(
    scenarios,
    new Set(workflows.filter(({ paused }) => paused).map(({ id }) => id)),
  );
  return {
    prompts: scheduled.length,
    agents: uniqueAgents(scheduled, options),
  };
}

function uniqueAgents(
  scenarios: readonly Scenario[],
  options: ScenarioOptions | undefined,
) {
  return new Set(
    scenarios.flatMap((scenario) =>
      scenario.agentModelIds.flatMap((id) => {
        const pair = options?.agentModels.find((item) => item.id === id);
        return pair ? [pair.agent] : [];
      }),
    ),
  ).size;
}
