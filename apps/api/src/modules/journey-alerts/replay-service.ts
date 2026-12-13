import {
  journeyAlertReplayExplanationSchema,
  readWorkflowContent,
  type JourneyAlertReplayExplanation,
  type SimulationOutcome,
  type WorkflowContent,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { accessContextService } from '../../access/access-context-service.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { SlackMessage } from '../../ports/integration-vendor.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { listHeldKeySurfaces } from '../simulations/held-keys-repository.js';
import { keyPlacementOf } from '../simulations/scenario-vault.js';
import { launchRun } from '../simulations/run-launch.js';
import { lockScenarioRunLaunches } from '../simulations/run-repository.js';
import { stepKeyOf } from './matcher.js';
import {
  findFinishedReplay,
  findRunsPerAgent,
  findStopHoldingRun,
  listJobScenarios,
  listJobVersionsInUse,
  listReplayAgentModels,
  listReplayJudgments,
  listReplayRuns,
  lockUnlaunchedStop,
  recordReplayExplained,
  recordReplayLaunched,
} from './replay-repository.js';
import {
  normalizeSimulationAgentName,
  type WorkspaceScope,
} from './repository.js';
import { readEarliestStopJourneys } from './settled-journeys.js';
import type { RawStoreReader } from '../../adapters/raw-store/index.js';
import {
  replyInThread,
  webLink,
  type SlackAlerts,
  type SlackDelivery,
} from './slack-delivery.js';
import { failureKindWords } from './words.js';

/**
 * The replay: launching a job stop's replay through `launchRun`,
 * and, once every run of it is judged, its explanation and the reply in the
 * first alert's Slack thread.
 */

/** What launching replays needs: present where simulations run. */
export interface ReplayLaunching {
  readonly snapshots: SnapshotReader;
  /** What each replay run may spend, as every scheduled run. */
  readonly timeBudgetSeconds: number;
}

/**
 * A stop no reason stopped whose replay still cannot start, and what was
 * found: a normal state, so nothing is stored on the stop and the job logs
 * it.
 */
export interface ReplayNotLaunched {
  readonly stopId: string;
  readonly why:
    /** This environment does not run simulations. */
    | 'simulations_not_configured'
    /** No selectable catalogue entry is this agent with this model. */
    | 'model_not_selectable'
    /** The job's workflow is archived or has no version in use. */
    | 'no_version_in_use'
    /** The job has no scenario to run. */
    | 'no_scenarios';
  readonly agent: string | null;
  readonly model: string | null;
}

export interface ReplayLaunchOutcome {
  /** Stops whose runs this call launched and stored. */
  readonly launched: string[];
  readonly notLaunched: ReplayNotLaunched[];
}

const REPLAY_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'journey-alerts-replay' },
  authorityUserId: null,
  authenticationMode: 'system',
};

/** Where the product's key goes (`keyPlacementOf`); none without one, or without a live key held on it. */
function placementOf(
  snapshot: Awaited<ReturnType<SnapshotReader['readVaultSnapshot']>>,
  productKey: string,
  heldKeys: ReadonlySet<string>,
) {
  const placement = keyPlacementOf(snapshot, productKey, heldKeys);
  if (placement === undefined)
    throw new InvariantViolationError(
      'Launching a replay failed: the workflow names a product its vault version does not have',
    );
  return placement;
}

function agentModelKey(agent: string, model: string): string {
  return JSON.stringify([normalizeSimulationAgentName(agent), model]);
}

/**
 * What the listed stops' replays launch with, one read per kind: the
 * catalogue entries that are the journeys' agents with their recorded
 * models, the jobs' versions in use and scenarios, and the workspace's runs
 * per agent.
 */
async function readLaunchInputs(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  stops: readonly {
    readonly workflowId: string;
    readonly agent: string;
    readonly model: string;
  }[],
) {
  const workflowIds = [...new Set(stops.map((stop) => stop.workflowId))];
  const [agentModels, versions, scenarios, runsPerAgent] = await Promise.all([
    listReplayAgentModels(db, { pairs: stops }),
    listJobVersionsInUse(db, { ...scope, workflowIds }),
    listJobScenarios(db, { ...scope, workflowIds }),
    findRunsPerAgent(db, scope),
  ]);
  const agentModelOf = new Map<string, (typeof agentModels)[number]>();
  for (const row of agentModels) {
    const key = agentModelKey(row.agent, row.model);
    if (!agentModelOf.has(key)) agentModelOf.set(key, row);
  }
  // Keyed as the column is typed; every row is one of the listed jobs'.
  const scenariosOf = new Map<string | null, (typeof scenarios)[number][]>();
  for (const row of scenarios)
    scenariosOf.set(row.workflow_id, [
      ...(scenariosOf.get(row.workflow_id) ?? []),
      row,
    ]);
  return {
    agentModelOf,
    versionOf: new Map(
      versions.map((version) => [version.workflow_id, version]),
    ),
    scenariosOf,
    runsPerAgent,
  };
}

/**
 * Launches each listed job stop's replay: every scenario of the job's
 * version in use, run as many times as the workspace runs each agent, by the
 * catalogue entry that is the earliest journey's agent with its recorded
 * model. The inputs are read once for every stop, and one vault snapshot per
 * distinct vault version, before any transaction (the snapshots are in the
 * blob store). One transaction per stop holds the stop, writes the runs and
 * stores their ids with `running`, so a retry that finds them stored
 * launches nothing again. The starting state is the workflow version's own
 * (`product_start`): a run takes it from the version it links to, and
 * `launchRun` has no way to start it otherwise.
 */
export async function launchStopReplays(
  deps: {
    readonly database: DatabaseRuntime['db'];
    /** Where a `clickhouse_settled` workspace's settled journeys are read. */
    readonly rawReader?: RawStoreReader | undefined;
    readonly wakeRunner?: (() => Promise<void>) | undefined;
    readonly replays: ReplayLaunching | undefined;
    readonly audit?: BulkAuditWriter;
    readonly now: () => Date;
  },
  scope: WorkspaceScope,
  stops: readonly { readonly id: string; readonly workflowId: string }[],
): Promise<ReplayLaunchOutcome> {
  const { database: db, audit = auditWriter } = deps;
  const earliest = await readEarliestStopJourneys(db, deps.rawReader, {
    ...scope,
    stopIds: stops.map((stop) => stop.id),
  });
  const firstOf = new Map(earliest.map((row) => [row.stop_id, row]));
  const withJourney = stops.map((stop) => {
    const first = firstOf.get(stop.id);
    // The decision launched it from this journey's agent and model.
    if (first?.agent == null || first.model === null)
      throw new InvariantViolationError(
        'A journey alert replay to launch has no journey with an agent and a recorded model.',
      );
    return { ...stop, agent: first.agent, model: first.model };
  });
  const outcome: ReplayLaunchOutcome = { launched: [], notLaunched: [] };
  const notLaunched = (
    stop: (typeof withJourney)[number],
    why: ReplayNotLaunched['why'],
  ) =>
    outcome.notLaunched.push({
      stopId: stop.id,
      why,
      agent: stop.agent,
      model: stop.model,
    });
  const { replays } = deps;
  if (replays === undefined) {
    for (const stop of withJourney)
      notLaunched(stop, 'simulations_not_configured');
    return outcome;
  }
  if (withJourney.length === 0) return outcome;
  const inputs = await readLaunchInputs(db, scope, withJourney);
  const launchable = withJourney.flatMap((stop) => {
    const agentModel = inputs.agentModelOf.get(
      agentModelKey(stop.agent, stop.model),
    );
    if (agentModel === undefined) {
      notLaunched(stop, 'model_not_selectable');
      return [];
    }
    const version = inputs.versionOf.get(stop.workflowId);
    if (version === undefined) {
      notLaunched(stop, 'no_version_in_use');
      return [];
    }
    const scenarios = inputs.scenariosOf.get(stop.workflowId) ?? [];
    if (scenarios.length === 0) {
      notLaunched(stop, 'no_scenarios');
      return [];
    }
    return [{ stop, agentModel, version, scenarios }];
  });
  // One storage read at a time: each buffers a whole snapshot, and a pass
  // may name many vault versions.
  const snapshotOf = new Map<
    string,
    Awaited<ReturnType<typeof replays.snapshots.readVaultSnapshot>>
  >();
  for (const id of new Set(
    launchable.map(({ version }) => version.brand_vault_version_id),
  ))
    // eslint-disable-next-line no-await-in-loop -- one storage read at a time
    snapshotOf.set(id, await replays.snapshots.readVaultSnapshot(scope, id));
  const { timeBudgetSeconds } = replays;
  const { runsPerAgent } = inputs;
  const heldKeys = await listHeldKeySurfaces(db, scope);
  try {
    for (const { stop, agentModel, version, scenarios } of launchable) {
      const snapshot = snapshotOf.get(version.brand_vault_version_id);
      if (snapshot === undefined)
        throw new InvariantViolationError(
          'A replay to launch has no vault snapshot read for its version.',
        );
      const placement = placementOf(snapshot, version.product_key, heldKeys);
      const at = deps.now();
      // eslint-disable-next-line no-await-in-loop -- one stop after another
      const launched = await db.transaction().execute(async (tx) => {
        // Shared, as the alerts pass takes it: a workspace deleted, or whose
        // organization stopped, since the alert was read gets no runs.
        if (!(await accessContextService.shareLiveWorkspace(tx, scope)))
          return false;
        // The schedule counts these runs: it waits for them to commit before
        // reading what is still due, and these wait for its launch.
        await lockScenarioRunLaunches(tx, scope);
        if (
          (await lockUnlaunchedStop(tx, { ...scope, stopId: stop.id })) ===
          undefined
        )
          return false;
        const workflowIds = [stop.workflowId];
        const [currentVersion] = await listJobVersionsInUse(tx, {
          ...scope,
          workflowIds,
        });
        if (currentVersion?.id !== version.id) return false;
        const currentScenarios = await listJobScenarios(tx, {
          ...scope,
          workflowIds,
        });
        const currentVersions = new Set(
          currentScenarios.map(
            ({ scenario_version_id }) => scenario_version_id,
          ),
        );
        const stillEligible = scenarios.filter(({ scenario_version_id }) =>
          currentVersions.has(scenario_version_id),
        );
        if (stillEligible.length === 0) return false;
        const runIds: string[] = [];
        for (const scenario of stillEligible)
          for (let left = runsPerAgent; left > 0; left -= 1) {
            // One transaction executor: launches run one after another.
            // eslint-disable-next-line no-await-in-loop
            const run = await launchRun(tx, audit, {
              ...scope,
              agentModelId: agentModel.id,
              runKind: 'scenario',
              workflowVersionId: version.id,
              scenarioVersionId: scenario.scenario_version_id,
              brandVaultVersionId: version.brand_vault_version_id,
              mcpSetting: 'found',
              keyPlacement: placement,
              timeBudgetSeconds,
              attribution: REPLAY_ATTRIBUTION,
              now: at,
            });
            runIds.push(run.runId);
          }
        await recordReplayLaunched(tx, { ...scope, stopId: stop.id, runIds });
        return true;
      });
      if (launched) outcome.launched.push(stop.id);
    }
  } finally {
    if (outcome.launched.length > 0) await deps.wakeRunner?.();
  }
  return outcome;
}

/** Runs that got the job done, as Analytics counts them. */
const DONE: ReadonlySet<SimulationOutcome> = new Set([
  'used_the_product',
  'needed_person_then_used',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
]);

type Judgment = Awaited<ReturnType<typeof listReplayJudgments>>[number];

/**
 * Where one run that did not get the job done stopped: the first step of
 * its workflow version it did not reach, the failure kind judged at that
 * step, and the line of its final message it claimed its outcome with.
 */
function stoppedRunOf(
  runId: string,
  content: WorkflowContent,
  rows: readonly Judgment[],
): JourneyAlertReplayExplanation['stopped'][number] {
  const unreached = new Set(
    rows
      .filter((row) => row.kind === 'step_reached' && row.flag === false)
      .map((row) => row.subject_step_key),
  );
  const step = content.steps.find((each) => unreached.has(each.key)) ?? null;
  const failure =
    step === null
      ? undefined
      : rows.find(
          (row) =>
            row.kind === 'failure_kind' && row.subject_step_key === step.key,
        );
  const claim = rows.find((row) => row.kind === 'claimed_outcome');
  return {
    runId,
    stepKey: step?.key ?? null,
    stepTitle: step?.title ?? null,
    failureKind: failure?.failure_kind ?? null,
    quote: claim?.evidence_text ?? null,
  };
}

/** What the judged-run job found for one run. */
export type ReplayJudged =
  /** The run is no replay's. */
  | { readonly kind: 'not_a_replay' }
  /** Another run of the stop's replay is not judged yet. */
  | { readonly kind: 'waiting'; readonly stopId: string }
  /** The replay was finished already, by an earlier judged event. */
  | { readonly kind: 'already_finished'; readonly stopId: string }
  | {
      readonly kind: 'stored';
      readonly stopId: string;
      readonly state: 'explained' | 'not_reproduced';
    };

export interface ReplayExplanationService {
  /**
   * When the run is a replay's and every run of that replay is judged,
   * builds and stores the stop's explanation and finished state in one
   * write.
   */
  explain(scope: WorkspaceScope, runId: string): Promise<ReplayJudged>;
  /** Replies in the stop's Slack thread with its explanation. */
  reply(scope: WorkspaceScope, stopId: string): Promise<SlackDelivery>;
}

/** Runs to the parts the explanation and the reply read. */
async function readReplay(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  runIds: readonly string[],
) {
  const runs = await listReplayRuns(db, { ...scope, runIds });
  // A stop holds the runs its launch wrote, and runs are never deleted.
  if (runs.length !== new Set(runIds).size)
    throw new InvariantViolationError(
      'A journey alert replay names a run the workspace does not hold.',
    );
  return runs;
}

function contentOf(run: { readonly content: unknown }): WorkflowContent {
  // A replay run is launched with its job's workflow version.
  if (run.content === null)
    throw new InvariantViolationError('A replay run has no workflow version.');
  return readWorkflowContent(run.content);
}

export function createReplayExplanationService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly slack?: SlackAlerts;
}): ReplayExplanationService {
  const { database: db, slack } = deps;

  return {
    async explain(scope, runId) {
      const stop = await findStopHoldingRun(db, { ...scope, runId });
      if (stop === undefined) return { kind: 'not_a_replay' };
      if (stop.replay_state !== 'running')
        return { kind: 'already_finished', stopId: stop.id };
      const runIds = stop.replay_run_ids;
      const runs = await readReplay(db, scope, runIds);
      if (runs.some((run) => !run.judged))
        return { kind: 'waiting', stopId: stop.id };
      const rows = await listReplayJudgments(db, { ...scope, runIds });
      const runOf = new Map(runs.map((run) => [run.id, run]));
      const stopped = runIds.flatMap((id) => {
        const own = rows.filter((row) => row.run_id === id);
        const outcome = own.find((row) => row.kind === 'outcome')?.outcome;
        // A skipped/failed/unobservable judging pass stores no outcome row;
        // do not fabricate an empty stopped run for it.
        if (outcome == null || DONE.has(outcome)) return [];
        const run = runOf.get(id);
        if (run === undefined)
          throw new InvariantViolationError('A replay run was not read.');
        return [stoppedRunOf(id, contentOf(run), own)];
      });
      const explanation: JourneyAlertReplayExplanation = {
        runIds: [...runIds],
        stopped,
      };
      const state = stopped.length === 0 ? 'not_reproduced' : 'explained';
      const stored = await recordReplayExplained(db, {
        ...scope,
        stopId: stop.id,
        state,
        explanation: JSON.stringify(explanation),
      });
      return stored
        ? { kind: 'stored', stopId: stop.id, state }
        : { kind: 'already_finished', stopId: stop.id };
    },

    async reply(scope, stopId) {
      if (slack === undefined) return { kind: 'not_sent' };
      const stop = await findFinishedReplay(db, { ...scope, stopId });
      // The judged-run job replies only after it stored the explanation.
      if (stop?.replay_explanation == null)
        throw new InvariantViolationError(
          'A journey alert replay to reply about has no stored explanation.',
        );
      // The first alert's message never reached Slack: no thread to reply in.
      if (stop.slack_channel_id === null || stop.slack_ts === null)
        return { kind: 'not_sent' };
      const runs = await readReplay(db, scope, stop.replay_run_ids);
      const [run] = runs;
      if (run === undefined)
        throw new InvariantViolationError('A finished replay holds no run.');
      const stepKey = stepKeyOf(stop.stop_key);
      const content = contentOf(run);
      const stepTitle =
        content.steps.find((step) => step.key === stepKey)?.title ?? stepKey;
      return replyInThread(
        db,
        slack,
        scope,
        { channelId: stop.slack_channel_id, ts: stop.slack_ts },
        replyMessageOf({
          slack,
          stepTitle,
          agent: run.agent,
          explanation: journeyAlertReplayExplanationSchema.parse(
            stop.replay_explanation,
          ),
        }),
      );
    },
  };
}

/**
 * The thread reply (product doc, section 10): `Replay for "Send the email"
 * finished: 2 of 3 Claude Code runs stopped at "Send the email".`, the
 * failure kind and the agent's words, and a link to each run that stopped.
 */
export function replyMessageOf(input: {
  readonly slack: SlackAlerts;
  readonly stepTitle: string;
  readonly agent: string;
  readonly explanation: JourneyAlertReplayExplanation;
}): SlackMessage {
  const { explanation } = input;
  const total = explanation.runIds.length;
  const runs = `${input.agent} ${total === 1 ? 'run' : 'runs'}`;
  const runLink = (runId: string, index: number) => ({
    label: `Open run ${String(index + 1)}`,
    url: webLink(input.slack, `/executions/${runId}`),
  });
  const heading = `Replay for "${input.stepTitle}" finished:`;
  const [first] = explanation.stopped;
  if (first === undefined)
    return {
      tone: 'reply',
      heading,
      lines: [
        {
          lead: null,
          text: `All ${String(total)} ${runs} finished the job, so the stop did not reproduce.`,
        },
      ],
      links: explanation.runIds.map(runLink),
    };
  const steps = new Set(explanation.stopped.map((run) => run.stepTitle));
  const [only] = steps;
  const where = steps.size === 1 && only != null ? ` at "${only}"` : '';
  const said = explanation.stopped.find((run) => run.quote !== null)?.quote;
  const kind = explanation.stopped.find(
    (run) => run.failureKind !== null,
  )?.failureKind;
  const detail = [
    kind == null ? null : `Failure kind: ${failureKindWords(kind)}.`,
    said == null ? null : `The agent said: "${said}"`,
  ].filter((part) => part !== null);
  return {
    tone: 'reply',
    heading,
    lines: [
      {
        lead: null,
        text: `${String(explanation.stopped.length)} of ${String(total)} ${runs} stopped${where}.`,
      },
      ...(detail.length === 0 ? [] : [{ lead: null, text: detail.join(' ') }]),
    ],
    links: explanation.stopped.map((run, index) => runLink(run.runId, index)),
  };
}
