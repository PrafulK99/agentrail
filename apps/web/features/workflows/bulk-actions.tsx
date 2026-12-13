'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Pause, Play } from 'lucide-react';
import type {
  BulkSelection,
  ExecutionQuota,
  Scenario,
  ScenarioOptions,
  SimulationBulkRunRequest,
  WorkflowSummary,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  FloatingBar,
  FloatingBarCount,
  FloatingBarSeparator,
} from '@agentrail/ui/components/floating-bar';
import { toast } from '@agentrail/ui/components/sonner';
import { ApiError, isUnconfirmedWrite } from '../../api/errors';
import { useExecutionQuota } from '../../api/execution-quota/queries';
import {
  useBulkDeleteScenarios,
  usePauseScenarios,
  useSetScenarioAgentModels,
} from '../../api/scenarios/mutations';
import { useBulkRunMutation } from '../../api/simulations/mutations';
import { usePauseWorkflows } from '../../api/workflows/mutations';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import {
  QuotaOfferAction,
  quotaOfferOf,
  type QuotaOffer,
} from '../execution-quota/quota-offer';
import { ScenarioModelPicker } from '../scenarios/model-picker';
import { workflowCopy as copy } from './copy';
import { runsStarted } from './list-model';

type AgentModels = ScenarioOptions['agentModels'];

/**
 * A Run now batch as it was sent: its idempotency key and its exact body.
 * One whose answer was lost is kept by the page, outside the dialog, so
 * every later Run sends this same batch with this same key until an answer
 * settles it.
 */
export interface BulkRunAttempt {
  readonly key: string;
  readonly request: SimulationBulkRunRequest;
}

/**
 * What a confirmation sends: the rows asked for, less those whose earlier
 * write is unconfirmed (it may have happened), and how many were left out.
 */
export function withoutUnconfirmed<T extends { readonly id: string }>(
  items: readonly T[] | undefined,
  unconfirmedIds: ReadonlySet<string>,
): { kept: T[] | undefined; leftOut: number } {
  if (items === undefined) return { kept: undefined, leftOut: 0 };
  const kept = items.filter(({ id }) => !unconfirmedIds.has(id));
  return { kept, leftOut: items.length - kept.length };
}

/** A pause or resume that failed: an unconfirmed one says so. */
export function pauseFailure(error: unknown) {
  return isUnconfirmedWrite(error)
    ? copy.pauseUnconfirmed
    : writeErrorMessage(error);
}

/** How many rows are selected, what can be done to them, and Clear. */
function BulkPill({
  label,
  count,
  clear,
  children,
}: {
  label: string;
  count: number;
  clear: () => void;
  children: ReactNode;
}) {
  return (
    <FloatingBar aria-label={label}>
      <FloatingBarCount>{copy.selected(count)}</FloatingBarCount>
      <FloatingBarSeparator />
      {children}
      <Button size="sm" variant="inverse-ghost" onClick={clear}>
        {copy.clear}
      </Button>
    </FloatingBar>
  );
}

/** Bulk actions for the selected workflows. Archive is an Admin's alone. */
export function WorkflowBulkBar({
  selected,
  scenarios,
  agentModels,
  admin,
  retainedRun,
  retainRun,
  clear,
  archive,
}: {
  selected: readonly WorkflowSummary[];
  /** The selected workflows' visible scenarios; undefined until read. */
  scenarios: readonly Scenario[] | undefined;
  /** Undefined until the agent models are read. */
  agentModels: AgentModels | undefined;
  admin: boolean;
  /** A Run now batch whose answer was lost; Run sends it again. */
  retainedRun: BulkRunAttempt | undefined;
  retainRun: (attempt: BulkRunAttempt | undefined) => void;
  clear: () => void;
  archive: () => void;
}) {
  const [open, setOpen] = useState<'run' | 'models'>();
  const pause = usePauseWorkflows();
  const workflowIds = selected.map(({ id }) => id);
  const pausedCount = selected.filter(({ paused }) => paused).length;
  return (
    <BulkPill label={copy.bulkActions} count={selected.length} clear={clear}>
      <Button
        size="sm"
        variant="inverse-ghost"
        disabled={scenarios === undefined}
        onClick={() => setOpen('run')}
      >
        <Play aria-hidden="true" />
        {copy.runNow}
      </Button>
      <Button
        size="sm"
        variant="inverse-ghost"
        disabled={scenarios === undefined || agentModels === undefined}
        onClick={() => setOpen('models')}
      >
        {copy.changeModels}
      </Button>
      <PauseButtons
        items={selected}
        variant="inverse-ghost"
        pending={pause.isPending}
        onSet={(paused) =>
          pause.mutate(
            { workflowIds, paused },
            {
              onSuccess: (result) =>
                toast.success(
                  copy.pausedWorkflows(
                    result.paused,
                    result.updatedWorkflowIds.length,
                  ),
                ),
              onError: (error) => toast.error(pauseFailure(error)),
            },
          )
        }
      />
      {admin ? (
        <Button size="sm" variant="danger" onClick={archive}>
          {copy.bulkLabels.archive}
        </Button>
      ) : null}
      {open === 'run' && scenarios ? (
        <RunNowDialog
          selection={{ workflowIds }}
          title={copy.bulkRunTitle}
          description={copy.bulkRunWorkflows(selected.length, scenarios.length)}
          pausedNote={
            pausedCount > 0 ? copy.bulkRunPausedWorkflows(pausedCount) : null
          }
          scenarios={scenarios}
          retained={retainedRun}
          retain={retainRun}
          close={() => setOpen(undefined)}
        />
      ) : null}
      {open === 'models' && scenarios && agentModels ? (
        <BulkModelsDialog
          selection={{ workflowIds }}
          scenarios={scenarios}
          agentModels={agentModels}
          close={() => setOpen(undefined)}
        />
      ) : null}
    </BulkPill>
  );
}

/** Bulk actions for the selected standalone scenarios. */
export function ScenarioBulkBar({
  selected,
  agentModels,
  retainedRun,
  retainRun,
  clear,
  remove,
}: {
  selected: readonly Scenario[];
  /** Undefined until the agent models are read. */
  agentModels: AgentModels | undefined;
  /** A Run now batch whose answer was lost; Run sends it again. */
  retainedRun: BulkRunAttempt | undefined;
  retainRun: (attempt: BulkRunAttempt | undefined) => void;
  clear: () => void;
  remove: () => void;
}) {
  const [open, setOpen] = useState<'run' | 'models'>();
  const pause = usePauseScenarios();
  const scenarioIds = selected.map(({ id }) => id);
  const pausedCount = selected.filter(({ paused }) => paused).length;
  return (
    <BulkPill
      label={copy.bulkScenarioActions}
      count={selected.length}
      clear={clear}
    >
      <Button size="sm" variant="inverse-ghost" onClick={() => setOpen('run')}>
        <Play aria-hidden="true" />
        {copy.runNow}
      </Button>
      <Button
        size="sm"
        variant="inverse-ghost"
        disabled={agentModels === undefined}
        onClick={() => setOpen('models')}
      >
        {copy.changeModels}
      </Button>
      <PauseButtons
        items={selected}
        variant="inverse-ghost"
        pending={pause.isPending}
        onSet={(paused) =>
          pause.mutate(
            { scenarioIds, paused },
            {
              onSuccess: (result) =>
                toast.success(
                  copy.pausedScenarios(
                    result.paused,
                    result.updatedScenarioIds.length,
                  ),
                ),
              onError: (error) => toast.error(pauseFailure(error)),
            },
          )
        }
      />
      <Button size="sm" variant="danger" onClick={remove}>
        {copy.deleteSelected}
      </Button>
      {open === 'run' ? (
        <RunNowDialog
          selection={{ scenarioIds }}
          title={copy.bulkRunTitle}
          description={copy.bulkRunScenarios(selected.length)}
          pausedNote={
            pausedCount > 0 ? copy.bulkRunPausedScenarios(pausedCount) : null
          }
          scenarios={selected}
          retained={retainedRun}
          retain={retainRun}
          close={() => setOpen(undefined)}
        />
      ) : null}
      {open === 'models' && agentModels ? (
        <BulkModelsDialog
          selection={{ scenarioIds }}
          scenarios={selected}
          agentModels={agentModels}
          close={() => setOpen(undefined)}
        />
      ) : null}
    </BulkPill>
  );
}

/** Pause while any is active, Resume while any is paused; both when mixed. */
export function PauseButtons({
  items,
  pending,
  variant = 'secondary',
  onSet,
}: {
  items: readonly { readonly paused: boolean }[];
  pending: boolean;
  variant?: 'secondary' | 'inverse-ghost';
  onSet: (paused: boolean) => void;
}) {
  return (
    <>
      {items.some(({ paused }) => !paused) ? (
        <Button
          size="sm"
          variant={variant}
          disabled={pending}
          onClick={() => onSet(true)}
        >
          <Pause aria-hidden="true" />
          {copy.pause}
        </Button>
      ) : null}
      {items.some(({ paused }) => paused) ? (
        <Button
          size="sm"
          variant={variant}
          disabled={pending}
          onClick={() => onSet(false)}
        >
          <Play aria-hidden="true" />
          {copy.resume}
        </Button>
      ) : null}
    </>
  );
}

/** The request body's selection, as the contract takes it. */
function selectionOf(selection: BulkSelection) {
  return {
    workflowIds: selection.workflowIds?.slice(),
    scenarioIds: selection.scenarioIds?.slice(),
  };
}

/**
 * Run now on a workflow (from its header) or on a selection (from a bulk
 * pill). Run freezes the batch (its key and exact body) and the page keeps
 * it until an answer settles it: a success or a refusal clears it, a lost
 * answer keeps it. While it is kept, every Run — a retry here, or after
 * closing and opening again, or after the list refreshed — sends that same
 * body with that same key, so a batch whose answer was lost never starts
 * twice. Once it starts, the dialog closes and a toast says what started,
 * unless the API skipped a scenario: then the dialog stays on the "Not run"
 * list.
 */
export function RunNowDialog({
  selection,
  title,
  description,
  pausedNote,
  scenarios,
  listScenarios = false,
  retained,
  retain,
  close,
}: {
  selection: BulkSelection;
  title: string;
  /** The line under the title; a workflow's header passes none. */
  description: string | null;
  pausedNote: string | null;
  /** What will run, to count the runs and name any not run. */
  scenarios: readonly Scenario[];
  /** List each scenario's text with its run count (a workflow's header). */
  listScenarios?: boolean;
  /** The batch whose answer was lost, if any. */
  retained: BulkRunAttempt | undefined;
  retain: (attempt: BulkRunAttempt | undefined) => void;
  close: () => void;
}) {
  const { role } = useOrganization();
  const quota = useExecutionQuota();
  const { run, send, resending } = useRunNowBatch(
    selection,
    retained,
    retain,
    close,
  );
  const result = run.data;
  const runs = scenarios.reduce(
    (total, scenario) => total + scenario.agentModelIds.length,
    0,
  );
  const quotaBlock =
    !resending && result === undefined
      ? quotaShortfall(quota.data, runs)
      : null;
  const lead = resending ? copy.bulkRunResend : description;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !run.isPending) close();
      }}
    >
      <DialogContent
        presentation="focused"
        showCloseButton={!run.isPending}
        {...(lead === null ? { 'aria-describedby': undefined } : {})}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {lead === null ? null : <DialogDescription>{lead}</DialogDescription>}
        </DialogHeader>
        {result ? (
          <SkippedScenarios skipped={result.skipped} scenarios={scenarios} />
        ) : resending ? (
          <Link
            href={routes.executions}
            className="text-sm underline underline-offset-2"
          >
            {copy.openExecutions}
          </Link>
        ) : (
          <RunNowSummary
            runs={runs}
            pausedNote={pausedNote}
            scenarios={listScenarios ? scenarios : null}
            quotaBlock={quotaBlock}
          />
        )}
        <RunNowError error={run.error} />
        <RunNowFooter
          offer={quotaOfferForRun(
            quotaBlock,
            run.error,
            quota.data,
            role === 'admin',
          )}
          done={result !== undefined}
          pending={run.isPending}
          blocked={quotaBlock !== null}
          runs={runs}
          send={send}
          close={close}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Sends the batch: its key and exact body frozen on the first Run and kept
 * by the page until an answer settles it.
 */
function useRunNowBatch(
  selection: BulkSelection,
  retained: BulkRunAttempt | undefined,
  retain: (attempt: BulkRunAttempt | undefined) => void,
  close: () => void,
) {
  const run = useBulkRunMutation();
  const router = useRouter();
  const send = () => {
    const attempt = retained ?? {
      key: crypto.randomUUID(),
      request: { ...selectionOf(selection), mcpSetting: 'found' as const },
    };
    // Kept before it is sent: an answer that never reaches this dialog
    // leaves the batch kept, never a second key for it.
    retain(attempt);
    run.mutate(
      { input: attempt.request, idempotencyKey: attempt.key },
      {
        onSuccess: (answer) => {
          retain(undefined);
          announceRuns(answer.runs, (href) => router.push(href));
          if (answer.skipped.length === 0) close();
        },
        onError: (error) => {
          if (!isUnconfirmedWrite(error)) retain(undefined);
        },
      },
    );
  };
  // Opened on a batch whose answer was lost: Run sends that batch, not the
  // selection, so the dialog says so instead of describing the selection.
  return { run, send, resending: retained !== undefined && run.isIdle };
}

function RunNowFooter({
  offer,
  done,
  pending,
  blocked,
  runs,
  send,
  close,
}: {
  offer: QuotaOffer | null;
  /** The batch started and the dialog stayed open on what was not run. */
  done: boolean;
  pending: boolean;
  blocked: boolean;
  runs: number;
  send: () => void;
  close: () => void;
}) {
  return (
    <DialogFooter>
      {offer === null ? null : (
        <QuotaOfferAction offer={offer} variant="secondary" />
      )}
      {done ? (
        <Button type="button" size="sm" onClick={close}>
          {copy.close}
          <DialogKeyHint action="submit" />
        </Button>
      ) : (
        <>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={close}
          >
            {copy.cancel}
            <DialogKeyHint action="close" />
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={pending || blocked}
            onClick={send}
          >
            {pending ? copy.runNowStarting : copy.runRuns(runs)}
            <DialogKeyHint action="submit" />
          </Button>
        </>
      )}
    </DialogFooter>
  );
}

/** More runs than the month has left, from the quota read before Run. */
function quotaShortfall(quota: ExecutionQuota | undefined, runs: number) {
  if (
    quota === undefined ||
    quota.limit === null ||
    quota.remaining === null ||
    runs <= quota.remaining
  )
    return null;
  return {
    remaining: quota.remaining,
    limit: quota.limit,
  };
}

/** Where to ask for more runs: shown when the month is short, or the API refused for it. */
function quotaOfferForRun(
  shortfall: ReturnType<typeof quotaShortfall>,
  error: unknown,
  quota: ExecutionQuota | undefined,
  isAdmin: boolean,
) {
  const refused =
    error instanceof ApiError && error.code === 'EXECUTION_QUOTA_EXCEEDED';
  return (shortfall !== null || refused) && quota
    ? quotaOfferOf(quota, isAdmin)
    : null;
}

/** A refusal in the API's words; a lost answer says Run won't start it twice. */
function RunNowError({ error }: { error: unknown }) {
  if (error === null) return null;
  return (
    <RequestError
      error={error}
      message={
        isUnconfirmedWrite(error)
          ? copy.bulkRunUnconfirmed
          : writeErrorMessage(error)
      }
    />
  );
}

/** What Run will start: the runs, the paused note, and each scenario from a workflow's header. */
function RunNowSummary({
  runs,
  pausedNote,
  scenarios,
  quotaBlock,
}: {
  runs: number;
  pausedNote: string | null;
  /** Listed with their run counts; null to leave them out. */
  scenarios: readonly Scenario[] | null;
  quotaBlock: ReturnType<typeof quotaShortfall>;
}) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      {scenarios ? <p>{copy.runsCounted(runs)}</p> : null}
      {pausedNote ? (
        <p className="text-muted-foreground">{pausedNote}</p>
      ) : null}
      {scenarios ? (
        <ul className="flex flex-col gap-2">
          {scenarios.map((scenario) => (
            <li
              key={scenario.id}
              className="flex items-start justify-between gap-3"
            >
              <span className="line-clamp-2">
                {scenario.currentVersion.ask}
              </span>
              <span className="shrink-0 font-numeric text-muted-foreground">
                {copy.scenarioRuns(scenario.agentModelIds.length)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {quotaBlock !== null ? (
        <p role="alert" className="text-sm text-[var(--tone-error-ink)]">
          {copy.bulkRunQuotaExceeded(
            runs,
            quotaBlock.remaining,
            quotaBlock.limit,
          )}
        </p>
      ) : null}
    </div>
  );
}

/** The scenarios the API did not run, each with its reason. */
function SkippedScenarios({
  skipped,
  scenarios,
}: {
  skipped: readonly { readonly scenarioId: string; readonly reason: string }[];
  scenarios: readonly Scenario[];
}) {
  const askOf = (scenarioId: string) =>
    scenarios.find(({ id }) => id === scenarioId)?.currentVersion.ask ??
    scenarioId;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="font-medium">{copy.bulkRunSkipped}</p>
      <ul className="flex flex-col gap-1 text-muted-foreground">
        {skipped.map((skip) => (
          <li key={skip.scenarioId}>
            {copy.bulkRunSkippedItem(askOf(skip.scenarioId), skip.reason)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * "Started 6 runs on 3 agents", with View runs: one run opens its page, more
 * open the Executions list. Nothing started, nothing said.
 */
function announceRuns(
  runs: readonly { readonly id: string; readonly agent: string }[],
  open: (href: string) => void,
) {
  const [first] = runs;
  if (first === undefined) return;
  const started = runsStarted(runs);
  const href =
    runs.length === 1 ? routes.execution(first.id) : routes.executions;
  toast.success(copy.runsStarted(started.runs, started.agents), {
    action: { label: copy.viewRuns, onClick: () => open(href) },
  });
}

/**
 * Sets the agents and models of every scenario in the selection to the ones
 * picked. It starts from the scenarios' own when they all share them.
 */
function BulkModelsDialog({
  selection,
  scenarios,
  agentModels,
  close,
}: {
  selection: BulkSelection;
  scenarios: readonly Scenario[];
  agentModels: AgentModels;
  close: () => void;
}) {
  const [value, setValue] = useState(() => sharedModels(scenarios));
  const apply = useSetScenarioAgentModels();
  // The change may have landed: applying again from here could overwrite
  // what someone else set since, so the picker locks until the person has
  // looked at the scenarios' current agents and models.
  const unconfirmed = apply.isError && isUnconfirmedWrite(apply.error);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !apply.isPending) close();
      }}
    >
      <DialogContent showCloseButton={!apply.isPending}>
        <DialogHeader>
          <DialogTitle>{copy.changeModels}</DialogTitle>
          <DialogDescription>
            {copy.changeModelsDescription(scenarios.length)}
          </DialogDescription>
        </DialogHeader>
        <ScenarioModelPicker
          options={agentModels}
          value={value}
          onChange={setValue}
          disabled={apply.isPending || unconfirmed}
        />
        {apply.isError ? (
          <RequestError
            error={apply.error}
            message={
              unconfirmed
                ? copy.modelsUnconfirmed
                : writeErrorMessage(apply.error)
            }
          />
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={apply.isPending}
            onClick={close}
          >
            {copy.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={apply.isPending || unconfirmed}
            onClick={() =>
              apply.mutate(
                { ...selectionOf(selection), agentModelIds: value },
                {
                  onSuccess: (result) => {
                    toast.success(
                      copy.modelsChanged(result.updatedScenarioIds.length),
                    );
                    close();
                  },
                },
              )
            }
          >
            {apply.isPending ? copy.applyingModels : copy.applyModels}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The scenarios' agent models when they all have the same ones; else none. */
function sharedModels(scenarios: readonly Scenario[]): string[] {
  const [first, ...rest] = scenarios;
  if (first === undefined) return [];
  const key = (ids: readonly string[]) => ids.toSorted().join(',');
  const shared = key(first.agentModelIds);
  return rest.every((scenario) => key(scenario.agentModelIds) === shared)
    ? [...first.agentModelIds]
    : [];
}

/**
 * Confirms deleting the selected scenarios, deletes each, and names any that
 * failed. Only failures that can be retried stay selected; the page keeps the
 * unconfirmed ones out of every later delete.
 */
export function ScenarioDeleteConfirm({
  scenarios,
  leftOut,
  close,
  done,
  narrow,
}: {
  /** Undefined while closed; empty when only unconfirmed failures are left. */
  scenarios: readonly Scenario[] | undefined;
  /** Selected scenarios kept out because an earlier delete is unconfirmed. */
  leftOut: number;
  close: () => void;
  done: () => void;
  narrow: (
    retryable: readonly Scenario[],
    settledIds: readonly string[],
    unconfirmedIds: readonly string[],
  ) => void;
}) {
  const remove = useBulkDeleteScenarios();
  const [failures, setFailures] = useState<string[]>([]);
  const count = scenarios?.length ?? 0;
  // Every failure left is unconfirmed: the outcomes stay listed, and nothing
  // can be sent again from here.
  const unsettled = scenarios !== undefined && count === 0;
  return (
    <ConfirmDialog
      open={scenarios !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          setFailures([]);
          close();
        }
      }}
      title={unsettled ? copy.bulkUnsettled : copy.bulkDeleteTitle(count)}
      description={
        unsettled ? copy.bulkUnsettledHint : copy.bulkDeleteDescription
      }
      confirmDisabled={unsettled}
      confirmLabel={copy.deleteSelected}
      pendingLabel={copy.requesting}
      cancelLabel={copy.cancel}
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        if (!scenarios || unsettled) return;
        remove.mutate(scenarios, {
          onSuccess: (results) => {
            const failed = results.filter(
              (result) => result.outcome.status === 'rejected',
            );
            if (failed.length === 0) {
              toast.success(copy.bulkDeleteDone(results.length));
              setFailures([]);
              done();
              return;
            }
            setFailures(
              failed.map((result) =>
                copy.bulkFailed(
                  result.scenario.currentVersion.ask,
                  result.outcome.status === 'rejected'
                    ? writeErrorMessage(result.outcome.reason)
                    : '',
                ),
              ),
            );
            // A delete whose answer was lost may have happened: it is never
            // offered again, so it cannot be sent twice.
            const retryable = failed.filter(
              (result) =>
                result.outcome.status === 'rejected' &&
                !isUnconfirmedWrite(result.outcome.reason),
            );
            narrow(
              retryable.map((result) => result.scenario),
              results
                .filter((result) => !retryable.includes(result))
                .map((result) => result.scenario.id),
              failed
                .filter((result) => !retryable.includes(result))
                .map((result) => result.scenario.id),
            );
          },
        });
      }}
    >
      {leftOut > 0 && !unsettled ? (
        <p className="text-sm text-muted-foreground">
          {copy.bulkLeftOut(leftOut)}
        </p>
      ) : null}
      {failures.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-[var(--tone-error-ink)]">
          {failures.map((failure) => (
            <li key={failure}>{failure}</li>
          ))}
        </ul>
      ) : null}
    </ConfirmDialog>
  );
}
