import {
  journeyAlertReplayExplanationSchema,
  readWorkflowContent,
  type JourneyAlertAgent,
  type JourneyAlertAnswer,
  type JourneyAlertJob,
  type JourneyAlertJobAgent,
  type JourneyAlertJobStep,
  type JourneyAlertJourneyStep,
  type JourneyAlertLine,
  type JourneyAlertLineKind,
  type JourneyAlertOutsideStop,
  type JourneyAlertPeriod,
  type JourneyAlertTableRow,
  type JourneyAlertReplay,
  type WorkflowStep,
} from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  Json,
  JourneyAlertReplayReason,
  JourneyAlertReplayState,
} from '@agentrail/db';
import { callFailed, pathTemplate } from '@agentrail/capture-schema';
import {
  isMcpTransportDiagnostic,
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import {
  readJobAgents,
  readOutcomeCounts,
  readStoppedAgents,
  readStoppedPerDay,
} from './settled-journeys.js';
import {
  rawStoreForWorkspace,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import { InvariantViolationError } from '../../errors/index.js';
import {
  matchedStepKey,
  alertJobsOf,
  NEVER_REACHED,
  outsidePartsOf,
  stepKeyOf,
  stopKindOf,
} from './matcher.js';
import { jobAlertRow, outsideAlertRow } from './table-view.js';
import {
  countJobAgents,
  listJobsInUse,
  listStops,
  listStopVersions,
  listWorkflowTitles,
  type OutcomeWindow,
  type WorkspaceScope,
} from './repository.js';

/**
 * A workspace's outcomes in a window, as jobs and outside groups: the Alerts
 * page's read (a period against the one before), which a first alert (every
 * outcome, "so far") and the daily summary (by when the pass stored each)
 * read too.
 */

const HOUR_MS = 3_600_000;
const PERIOD_MS: Record<JourneyAlertPeriod, number> = {
  '24h': 24 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
  '30d': 30 * 24 * HOUR_MS,
};

/** The page's period by journey end time, against the one before it. */
export function endedWithin(
  period: JourneyAlertPeriod,
  now: Date,
): Extract<OutcomeWindow, { by: 'ended' }> {
  const length = PERIOD_MS[period];
  return {
    by: 'ended',
    previousFrom: new Date(now.getTime() - 2 * length),
    from: new Date(now.getTime() - length),
    to: now,
  };
}

export interface PeriodView {
  readonly jobs: JourneyAlertJob[];
  readonly outside: JourneyAlertOutsideStop[];
  readonly probes: number;
  readonly alerts: JourneyAlertTableRow[];
  /** Whether the workspace has any stored alert stop across all time. */
  readonly hasAnyStops: boolean;
  /** Per job, the agents that finished it in the later period. */
  readonly finishedAgents: ReadonlyMap<string, JourneyAlertAgent[]>;
}

interface Tally {
  current: number;
  previous: number;
}

const tally = (): Tally => ({ current: 0, previous: 0 });

function add(into: Tally, current: boolean, count: number): void {
  if (current) into.current += count;
  else into.previous += count;
}

export function replayOf(stop: {
  readonly replay_state: JourneyAlertReplayState | null;
  readonly replay_reason: JourneyAlertReplayReason | null;
  readonly replay_explanation: Json | null;
}): JourneyAlertReplay | null {
  if (stop.replay_state === null) return null;
  return {
    state: stop.replay_state,
    reason: stop.replay_reason,
    explanation:
      stop.replay_explanation === null
        ? null
        : journeyAlertReplayExplanationSchema.parse(stop.replay_explanation),
  };
}

const byCount = <T extends { readonly count: number }>(a: T, b: T) =>
  b.count - a.count;

/** A line's place among a step's lines. */
const LINE_ORDER: Record<JourneyAlertLineKind, number> = {
  refused: 0,
  did_not_continue: 1,
  waiting_on_sign_in: 2,
};

type StopRow = Awaited<ReturnType<typeof listStops>>[number];

/** The line a job stop's key names; outside stops have none. */
export function lineOf(stop: { readonly stop_key: string }) {
  return stopKindOf(stop.stop_key);
}

function addAgent(
  list: JourneyAlertAgent[],
  agent: { readonly name: string | null; readonly model: string | null },
  count: number,
): void {
  const index = list.findIndex(
    (each) => each.name === agent.name && each.model === agent.model,
  );
  const same = list[index];
  if (same === undefined) list.push({ ...agent, count });
  else list[index] = { ...same, count: same.count + count };
}

export async function readPeriodView(
  executor: DatabaseExecutor,
  /** Where a `clickhouse_settled` workspace's settled journeys are read. */
  reader: RawStoreReader | undefined,
  scope: WorkspaceScope,
  window: OutcomeWindow,
  options: {
    /** The daily summary includes jobs whose replay finished within the window. */
    readonly listedStopIds?: readonly string[];
    readonly activeOnly?: boolean;
    readonly table?: boolean;
  } = {},
): Promise<PeriodView> {
  const input = { ...scope, window };
  const [counts, agentRows, jobAgentRows, dayRows, allStops, jobRows] =
    await Promise.all([
      readOutcomeCounts(executor, reader, input),
      readStoppedAgents(executor, reader, input),
      readJobAgents(executor, reader, input),
      readStoppedPerDay(executor, reader, input),
      listStops(executor, scope, options.table === true),
      listJobsInUse(executor, scope),
    ]);
  const excluded = new Set(
    options.activeOnly
      ? allStops
          .filter((stop) => stop.state !== 'open' || stop.muted)
          .map((stop) => stop.id)
      : [],
  );
  const stops = allStops.filter((stop) => !excluded.has(stop.id));
  const inUse = alertJobsOf(jobRows);
  const stopById = new Map(stops.map((stop) => [stop.id, stop]));
  /** Whether a stopped outcome's stop is a job's sign-in stop. */
  const isSignIn = (stopId: string | null) => {
    const stop = stopId === null ? undefined : stopById.get(stopId);
    return (
      stop !== undefined &&
      stop.kind === 'job' &&
      lineOf(stop) === 'waiting_on_sign_in'
    );
  };

  const jobs = new Map<
    string,
    { counted: Tally; finished: Tally; stopped: Tally; waitingOnSignIn: Tally }
  >();
  const stopped = new Map<string, Tally>();
  const answers = new Map<string, Map<string, number>>();
  let probes = 0;
  for (const row of counts) {
    if (row.stop_id !== null && excluded.has(row.stop_id)) continue;
    if (row.kind === 'probe') {
      if (row.current) probes += row.count;
      continue;
    }
    if (row.kind === 'job' && row.workflow_id !== null) {
      const job = jobs.get(row.workflow_id) ?? {
        counted: tally(),
        finished: tally(),
        stopped: tally(),
        waitingOnSignIn: tally(),
      };
      jobs.set(row.workflow_id, job);
      add(job.counted, row.current, row.count);
      add(
        row.result === 'finished'
          ? job.finished
          : isSignIn(row.stop_id)
            ? job.waitingOnSignIn
            : job.stopped,
        row.current,
        row.count,
      );
    }
    if (row.stop_id === null) continue;
    const stop = stopped.get(row.stop_id) ?? tally();
    stopped.set(row.stop_id, stop);
    add(stop, row.current, row.count);
    if (row.current && row.answer !== null) {
      const each = answers.get(row.stop_id) ?? new Map<string, number>();
      answers.set(row.stop_id, each);
      each.set(row.answer, (each.get(row.answer) ?? 0) + row.count);
    }
  }

  const agents = new Map<string, JourneyAlertAgent[]>();
  const evidence = new Map<string, { proven: number; inferred: number }>();
  for (const row of agentRows) {
    if (row.stop_id === null) continue;
    const list = agents.get(row.stop_id) ?? [];
    agents.set(row.stop_id, list);
    addAgent(list, { name: row.agent, model: row.model }, row.count);
    const proof = evidence.get(row.stop_id) ?? { proven: 0, inferred: 0 };
    evidence.set(row.stop_id, proof);
    if (row.proven) proof.proven += row.count;
    else proof.inferred += row.count;
  }

  const visibleJobAgents = jobAgentRows.filter(
    (row) => row.stop_id === null || !excluded.has(row.stop_id),
  );
  const { jobAgents, finishedAgents } = jobAgentsOf(visibleJobAgents, isSignIn);
  const jobEvidence = jobEvidenceOf(visibleJobAgents);

  const perDay = new Map<string, { day: string; stopped: number }[]>();
  for (const row of dayRows) {
    if (row.stop_id === null) continue;
    const list = perDay.get(row.stop_id) ?? [];
    perDay.set(row.stop_id, list);
    list.push({ day: row.day, stopped: row.count });
  }

  const answersOf = (stopId: string): JourneyAlertAnswer[] =>
    [...(answers.get(stopId) ?? new Map<string, number>())]
      .map(([answer, count]) => ({ answer, count }))
      .sort(byCount);
  const proofOf = (stopId: string) =>
    evidence.get(stopId) ?? { proven: 0, inferred: 0 };

  // The jobs in use, then any job agents were counted in that has none now.
  const inUseIds = new Set(inUse.map((job) => job.workflowId));
  const listedJobIds = (options.listedStopIds ?? []).flatMap((stopId) => {
    const workflowId = stopById.get(stopId)?.workflow_id;
    return workflowId === undefined || workflowId === null ? [] : [workflowId];
  });
  const formerIds = [...new Set([...jobs.keys(), ...listedJobIds])].filter(
    (id) => !inUseIds.has(id),
  );
  const legacyJobIds = new Set([...inUseIds, ...formerIds]);
  const historicalJobIds = options.table
    ? [
        ...new Set(
          stops.flatMap((stop) =>
            stop.workflow_id === null || legacyJobIds.has(stop.workflow_id)
              ? []
              : [stop.workflow_id],
          ),
        ),
      ]
    : [];
  const formerJobTitles = await listWorkflowTitles(executor, {
    ...scope,
    workflowIds: [...formerIds, ...historicalJobIds],
  });
  const inUseSteps = new Map(inUse.map((job) => [job.workflowId, job.steps]));
  const formerTitles = await formerStepTitles(
    executor,
    scope,
    stops,
    inUseSteps,
  );

  const jobEntries = [
    ...inUse.map((job) => ({
      workflowId: job.workflowId,
      title: job.title,
      steps: job.steps,
    })),
    ...[...formerIds, ...historicalJobIds].map((workflowId) => {
      const title = formerJobTitles.find((row) => row.id === workflowId)?.title;
      // The outcome's workflow is a foreign key in the same workspace.
      if (title === undefined)
        throw new InvariantViolationError(
          'A journey alert outcome names a workflow the workspace does not hold.',
        );
      return { workflowId, title, steps: [] };
    }),
  ];

  const lineOfStop = (stop: StopRow): JourneyAlertLine => {
    const kind = lineOf(stop);
    const counted = stopped.get(stop.id) ?? tally();
    return {
      kind,
      stopped: counted.current,
      previousStopped: counted.previous,
      // A refused line's answers; a did-not-continue line's are the ones
      // production tracking gave (`unknown`), `never_reached` being none.
      answers:
        kind === 'refused'
          ? answersOf(stop.id)
          : kind === 'did_not_continue'
            ? answersOf(stop.id).filter((each) => each.answer !== NEVER_REACHED)
            : [],
      agents: (agents.get(stop.id) ?? []).sort(byCount),
      ...proofOf(stop.id),
      stopId: stop.id,
      firstSeenAt: stop.first_seen_at.toISOString(),
      replay: replayOf(stop),
    };
  };

  const jobView = jobEntries.map((entry): JourneyAlertJob => {
    const counted = jobs.get(entry.workflowId) ?? {
      counted: tally(),
      finished: tally(),
      stopped: tally(),
      waitingOnSignIn: tally(),
    };
    const jobStops = stops.filter(
      (stop) => stop.kind === 'job' && stop.workflow_id === entry.workflowId,
    );
    const formerKeys = [
      ...new Set(
        jobStops
          .map((stop) => stepKeyOf(stop.stop_key))
          .filter((key) => !entry.steps.some((step) => step.key === key)),
      ),
    ];
    const keys = [
      ...entry.steps.map((step) => ({
        key: step.key,
        title: step.title,
        inJob: true,
      })),
      ...formerKeys.map((key) => ({
        key,
        title:
          jobStops
            .filter((stop) => stepKeyOf(stop.stop_key) === key)
            .map((stop) => formerTitles.get(stop.id))
            .find((title) => title !== undefined) ?? null,
        inJob: false,
      })),
    ];
    const steps = keys.map(({ key, title, inJob }): JourneyAlertJobStep => ({
      key,
      title,
      inJob,
      lines: jobStops
        .filter((stop) => stepKeyOf(stop.stop_key) === key)
        .map(lineOfStop)
        .sort((a, b) => LINE_ORDER[a.kind] - LINE_ORDER[b.kind]),
    }));
    return {
      workflowId: entry.workflowId,
      title: entry.title,
      counted: counted.counted.current,
      finished: counted.finished.current,
      stopped: counted.stopped.current,
      waitingOnSignIn: counted.waitingOnSignIn.current,
      previous: {
        counted: counted.counted.previous,
        finished: counted.finished.previous,
        stopped: counted.stopped.previous,
        waitingOnSignIn: counted.waitingOnSignIn.previous,
      },
      ...(jobEvidence.get(entry.workflowId) ?? { proven: 0, inferred: 0 }),
      agents: (jobAgents.get(entry.workflowId) ?? []).sort(
        (a, b) => b.counted - a.counted,
      ),
      steps,
      perDay: jobStops.flatMap((stop) =>
        (perDay.get(stop.id) ?? []).map((day) => ({
          day: day.day,
          stepKey: stepKeyOf(stop.stop_key),
          kind: lineOf(stop),
          stopped: day.stopped,
        })),
      ),
    };
  });

  const outside = stops.flatMap((stop): JourneyAlertOutsideStop[] => {
    if (stop.kind !== 'outside') return [];
    const counted = stopped.get(stop.id) ?? tally();
    if (!options.table && counted.current === 0 && counted.previous === 0)
      return [];
    // The stops table's check: an outside stop names its surface.
    if (stop.entry_surface === null)
      throw new InvariantViolationError(
        'An outside-known-jobs stop has no surface.',
      );
    return [
      {
        stopId: stop.id,
        surface: stop.entry_surface,
        ...outsidePartsOf(stop.stop_key),
        stopped: counted.current,
        previousStopped: counted.previous,
        agents: (agents.get(stop.id) ?? []).sort(byCount),
        ...proofOf(stop.id),
        perDay: perDay.get(stop.id) ?? [],
        firstSeenAt: stop.first_seen_at.toISOString(),
        replay: replayOf(stop),
      },
    ];
  });

  function statusOf(stopId: string) {
    const stop = stopById.get(stopId);
    if (stop?.number === undefined)
      throw new InvariantViolationError('Alert row has no scoped stop number.');
    return { number: stop.number, state: stop.state, muted: stop.muted };
  }
  const alerts = options.table
    ? [
        ...jobView.flatMap((job) =>
          job.steps.flatMap((step) =>
            step.lines.map((line) =>
              jobAlertRow(statusOf(line.stopId), job.title, step, line),
            ),
          ),
        ),
        ...outside.map((stop) => outsideAlertRow(statusOf(stop.stopId), stop)),
      ]
    : [];

  return {
    jobs: jobView
      .filter((job) => legacyJobIds.has(job.workflowId))
      .sort((a, b) => b.stopped - a.stopped),
    outside: outside
      .filter((stop) => stop.stopped > 0 || stop.previousStopped > 0)
      .sort((a, b) => b.stopped - a.stopped),
    probes,
    alerts,
    hasAnyStops: allStops.length > 0,
    finishedAgents,
  };
}

/**
 * Per job, each agent and model with how many counted, finished, stopped
 * and are waiting on sign-in; and the agents that finished it.
 */
function jobAgentsOf(
  rows: Awaited<ReturnType<typeof countJobAgents>>,
  isSignIn: (stopId: string | null) => boolean,
): {
  jobAgents: Map<string, JourneyAlertJobAgent[]>;
  finishedAgents: Map<string, JourneyAlertAgent[]>;
} {
  const jobAgents = new Map<string, JourneyAlertJobAgent[]>();
  const finishedAgents = new Map<string, JourneyAlertAgent[]>();
  for (const row of rows) {
    if (row.workflow_id === null) continue;
    const list = jobAgents.get(row.workflow_id) ?? [];
    jobAgents.set(row.workflow_id, list);
    const index = list.findIndex(
      (each) => each.name === row.agent && each.model === row.model,
    );
    const agent = list[index] ?? {
      name: row.agent,
      model: row.model,
      counted: 0,
      finished: 0,
      stopped: 0,
      waitingOnSignIn: 0,
    };
    const finished = row.result === 'finished';
    const signIn = !finished && isSignIn(row.stop_id);
    const next = {
      ...agent,
      counted: agent.counted + row.count,
      finished: agent.finished + (finished ? row.count : 0),
      stopped: agent.stopped + (!finished && !signIn ? row.count : 0),
      waitingOnSignIn: agent.waitingOnSignIn + (signIn ? row.count : 0),
    };
    if (index === -1) list.push(next);
    else list[index] = next;
    if (finished) {
      const done = finishedAgents.get(row.workflow_id) ?? [];
      finishedAgents.set(row.workflow_id, done);
      addAgent(done, { name: row.agent, model: row.model }, row.count);
    }
  }
  for (const list of finishedAgents.values()) list.sort(byCount);
  return { jobAgents, finishedAgents };
}

/**
 * Per job, how many of every journey counted in it, finished or not, were
 * proven and inferred.
 */
function jobEvidenceOf(
  rows: Awaited<ReturnType<typeof countJobAgents>>,
): Map<string, { proven: number; inferred: number }> {
  const evidence = new Map<string, { proven: number; inferred: number }>();
  for (const row of rows) {
    if (row.workflow_id === null) continue;
    const proof = evidence.get(row.workflow_id) ?? { proven: 0, inferred: 0 };
    evidence.set(row.workflow_id, proof);
    if (row.proven) proof.proven += row.count;
    else proof.inferred += row.count;
  }
  return evidence;
}

/**
 * Titles of the job stops whose step is no longer in their job's
 * version in use, by stop: from the latest version agents were counted against
 * that names the step.
 */
async function formerStepTitles(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  stops: readonly StopRow[],
  inUseSteps: ReadonlyMap<string, readonly WorkflowStep[]>,
): Promise<Map<string, string>> {
  const formerStops = stops.filter(
    (stop) =>
      stop.kind === 'job' &&
      stop.workflow_id !== null &&
      !(inUseSteps.get(stop.workflow_id) ?? []).some(
        (step) => step.key === stepKeyOf(stop.stop_key),
      ),
  );
  // The latest version first: a step no longer in the job keeps the title
  // of the latest version agents were counted against.
  const formerTitles = new Map<string, string>();
  for (const row of await listStopVersions(executor, {
    ...scope,
    stopIds: formerStops.map((stop) => stop.id),
  })) {
    if (row.stop_id === null || formerTitles.has(row.stop_id)) continue;
    const stop = formerStops.find((each) => each.id === row.stop_id);
    const key = stop === undefined ? undefined : stepKeyOf(stop.stop_key);
    const title = readWorkflowContent(row.content).steps.find(
      (step) => step.key === key,
    )?.title;
    if (title !== undefined) formerTitles.set(row.stop_id, title);
  }

  return formerTitles;
}

/** Each journey's steps, transport diagnostics left out (section 4.2). */
export async function stepsOfJourneys(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  reader: RawStoreReader | undefined,
  journeyIds: readonly string[],
): Promise<Map<string, LinkageEvent[]>> {
  const steps = new Map<string, LinkageEvent[]>();
  if (journeyIds.length === 0) return steps;
  const raw = await rawStoreForWorkspace(executor, scope, reader);
  for (const row of await raw.journeyStepEvents(scope, journeyIds)) {
    const event = linkageEventSchema.parse(row.event);
    if (isMcpTransportDiagnostic(event)) continue;
    const list = steps.get(row.journey_id) ?? [];
    steps.set(row.journey_id, list);
    list.push(event);
  }
  return steps;
}

/**
 * One journey's last `count` steps formatted for the Alerts UI and emails.
 * Each step that matches a step of `jobSteps` carries that step's title.
 */
export function formatLastSteps(
  events: readonly LinkageEvent[],
  jobSteps: readonly WorkflowStep[],
  count: number,
): JourneyAlertJourneyStep[] {
  const titleOf = (event: LinkageEvent) => {
    const key = matchedStepKey(event, jobSteps);
    return jobSteps.find((step) => step.key === key)?.title ?? null;
  };
  return events.slice(-count).map((event) => ({
    at: new Date(event.start).toISOString(),
    surface: event.surface,
    method: event.http?.method ?? null,
    host: event.http?.host ?? null,
    path: event.http?.path ?? null,
    status: event.http?.status ?? null,
    tool: event.http?.tool ?? null,
    failed: callFailed(event) === true,
    jobStepTitle: titleOf(event),
  }));
}

/**
 * These journeys' last `count` steps, by journey. For a job's stop, each
 * step that matches a step of the job's version in use carries that step's
 * title.
 */
export async function lastStepsOf(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  reader: RawStoreReader | undefined,
  journeys: readonly {
    readonly journeyId: string;
    readonly workflowId: string | null;
  }[],
  count: number,
): Promise<Map<string, JourneyAlertJourneyStep[]>> {
  const [steps, jobRows] = await Promise.all([
    stepsOfJourneys(
      executor,
      scope,
      reader,
      journeys.map((journey) => journey.journeyId),
    ),
    journeys.some((journey) => journey.workflowId !== null)
      ? listJobsInUse(executor, scope)
      : Promise.resolve([]),
  ]);
  const jobSteps = new Map(
    alertJobsOf(jobRows).map((job) => [job.workflowId, job.steps]),
  );
  return new Map(
    journeys.map(({ journeyId, workflowId }) => {
      const words: readonly WorkflowStep[] =
        workflowId === null ? [] : (jobSteps.get(workflowId) ?? []);
      return [
        journeyId,
        formatLastSteps(steps.get(journeyId) ?? [], words, count),
      ];
    }),
  );
}

/**
 * A journey's last failed request as its method and path template; null when no failed step carries
 * a request.
 */
export function lastFailedRequestOf(
  steps: readonly LinkageEvent[],
): string | null {
  const http = steps.findLast(
    (event) => callFailed(event) === true && event.http !== null,
  )?.http;
  if (http === undefined || http === null) return null;
  return `${http.method.toUpperCase()} ${pathTemplate(http.path)}`;
}
