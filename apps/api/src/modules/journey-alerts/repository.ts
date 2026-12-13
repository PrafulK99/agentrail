import { pipelineStorage } from '../../ports/pipeline-storage.js';
import {
  sql,
  type DatabaseExecutor,
  type RawBuilder,
  type JourneyAlertEntrySurface,
  type JourneyAlertOutcomeKind,
  type JourneyAlertReplayReason,
  type JourneyAlertResult,
  type JourneyAlertSlackState,
  type JourneyAlertStopState,
} from '@agentrail/db';

import { QUEUE_SETTLE_MARGIN_MS } from '../journey-linking/settlement.js';
import type { AttemptCorrection } from './attempts.js';
import type { TimestampTextCursor } from '../../domain/keyset-cursor.js';
import { versionInUseOf } from '../workflows/repository.js';
import type { HiddenJourneyWindow } from '../../domain/hidden-journey-windows.js';

/**
 * Journey alerts' queries.
 * Every read and write filters by `org_id` and `workspace_id`, except the
 * two workspace scans, which read scopes only across tenants and hand each
 * to a job that carries both (agentrail/packages/db/AGENTS.md).
 */

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** A page of workspaces, after the last one the page before ended on. */
export interface WorkspacePage {
  readonly after: string | null;
  readonly limit: number;
}

/**
 * When a workspace's journeys are settled: a journey
 * whose last step arrived before this is one the linker will never join
 * anything to. The linker counts its window back from the earliest call it
 * has not linked yet (`journey-linking/repository.ts`, `pendingBranches`:
 * one that added events, frames or telemetry, or whose telemetry work no
 * run has linked), or from now when none waits.
 */
function settledBefore(
  executor: DatabaseExecutor,
  now: Date,
  queueSettledAt: Date | 'paused',
  workspace: {
    readonly orgId: RawBuilder<string> | string;
    readonly workspaceId: RawBuilder<string> | string;
    readonly windowMinutes: RawBuilder<number>;
  },
): RawBuilder<Date> {
  const { orgId, workspaceId, windowMinutes } = workspace;
  const queueAt = queueSettledAt === 'paused' ? '-infinity' : queueSettledAt;
  // In `clickhouse` mode, and after it while its gap is open (calls it sent
  // may still be queued), a call is in PostgreSQL only once the ingest worker
  // has flushed it, so the queue's backlog bounds "now" too
  // (`queueSettledAt`; `-infinity` while the queue is behind). The pending
  // calls are `pendingLedgerCalls`' two branches, each on its partial index:
  // a call of nothing but unkeyed crawler visits is never linked, and never
  // holds settlement back.
  return sql<Date>`least(
    case
      when exists (
        select 1 from workspaces as mode
        where mode.org_id = ${orgId} and mode.id = ${workspaceId}
          and ${pipelineStorage(executor).queueOnly('mode')}
      ) then ${queueAt}::timestamptz
      else ${now}::timestamptz
    end,
    (
      select min(pending.received_at)
      from journey_ingest_calls as pending
      where pending.org_id = ${orgId}
        and pending.workspace_id = ${workspaceId}
        and pending.linked_run_id is null
        and not ${pipelineStorage(executor).stored('pending')}
        and (
          pending.accepted > 0 or pending.frame_batches > 0
          or pending.span_records > 0 or pending.log_records > 0
        )
    ),
    (
      select min(stored.received_at)
      from journey_ingest_calls as stored
      where stored.org_id = ${orgId}
        and stored.workspace_id = ${workspaceId}
        and stored.linked_run_id is null
        and ${pipelineStorage(executor).stored('stored')}
        and (
          (stored.accepted - stored.crawler_events) > 0 or stored.frame_batches > 0
          or stored.span_records > 0 or stored.log_records > 0
        )
    ),
    (
      select min(traced.received_at)
      from journey_telemetry_work as work
      inner join journey_ingest_calls as traced
        on traced.org_id = work.org_id
        and traced.workspace_id = work.workspace_id
        and traced.id = work.call_id
      where work.org_id = ${orgId}
        and work.workspace_id = ${workspaceId}
        and work.linked_run_id is null
    )
  ) - make_interval(mins => ${windowMinutes})`;
}

/**
 * Whether the workspace is in `clickhouse` mode or out of it with its gap
 * open: only then does its pass read the queue's backlog.
 */
export async function hasQueueOnlyWorkspace(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .where(pipelineStorage(executor).queueOnly())
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

// Both scans mirror decide(): a settled completion supersedes any job stop,
// including a rule-based one stored before projection. A failed attempt keeps
// a rules' stop and only turns a tracking-unknown stop into a refusal.
const corrections = sql`
  select outcome.workflow_id as "workflowId", outcome.workflow_version_id as "workflowVersionId",
         stop.stop_key as "stopKey", bool_or(attempt.state = 'completed') as completed
  from journey_alert_outcomes outcome
  join journey_alert_stops stop
    on stop.org_id = outcome.org_id and stop.workspace_id = outcome.workspace_id
    and stop.id = outcome.stop_id
  join linked_journey_members member
    on member.org_id = outcome.org_id and member.workspace_id = outcome.workspace_id
    and member.journey_id = outcome.journey_id
  join workflow_attempts attempt
    on attempt.org_id = outcome.org_id and attempt.workspace_id = outcome.workspace_id
    and attempt.workflow_id = outcome.workflow_id and attempt.start_event_id = member.event_id
    and attempt.environment = 'production'
  where outcome.org_id = linked_journeys.org_id
    and outcome.workspace_id = linked_journeys.workspace_id
    and outcome.journey_id = linked_journeys.id
    and outcome.result = 'stopped'
  group by outcome.workflow_id, outcome.workflow_version_id, outcome.answer, stop.stop_key
  having not bool_or(attempt.state = 'pending' or attempt.next_evaluation_at is not null)
     and (bool_or(attempt.state = 'completed')
          or (outcome.answer = 'unknown' and bool_or(attempt.state = 'failed')))
`;

const needsEvaluation = sql<boolean>`(
  not exists (
    select 1 from journey_alert_outcomes outcome
    where outcome.org_id = linked_journeys.org_id
      and outcome.workspace_id = linked_journeys.workspace_id
      and outcome.journey_id = linked_journeys.id
  ) or exists (${corrections})
)`;

/**
 * The alerts pass's scan, across tenants: undeleted workspaces of active
 * organizations holding a settled agent journey whose last step arrived at
 * or after `since`, and which is new or has a corrected attempt.
 */
export async function listWorkspacesToEvaluate(
  executor: DatabaseExecutor,
  input: WorkspacePage & {
    readonly now: Date;
    readonly since: Date;
    /** `queueSettledAt`, for workspaces in `clickhouse` mode. */
    readonly queueSettledAt: Date | 'paused';
  },
): Promise<WorkspaceScope[]> {
  let query = executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['workspaces.org_id as orgId', 'workspaces.id as workspaceId'])
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .where((outer) =>
      outer.exists(
        outer
          .selectFrom('linked_journeys')
          .select(sql`1`.as('one'))
          .whereRef('linked_journeys.org_id', '=', 'workspaces.org_id')
          .whereRef('linked_journeys.workspace_id', '=', 'workspaces.id')
          .where('linked_journeys.actor_kind', '=', 'agent')
          .where(
            'linked_journeys.last_received_at',
            '<',
            settledBefore(executor, input.now, input.queueSettledAt, {
              orgId: sql.ref('workspaces.org_id'),
              workspaceId: sql.ref('workspaces.id'),
              windowMinutes: sql.ref('workspaces.journey_window_minutes'),
            }),
          )
          .where('linked_journeys.last_received_at', '>=', input.since)
          .where(needsEvaluation),
      ),
    );
  if (input.after !== null)
    query = query.where('workspaces.id', '>', input.after);
  return query.orderBy('workspaces.id').limit(input.limit).execute();
}

/**
 * The daily summary's scan, across tenants: undeleted workspaces of active
 * organizations with a `job` or `outside` outcome stored since `since`, the
 * column the summary counts by (decision 8).
 */
export async function listWorkspacesToSummarize(
  executor: DatabaseExecutor,
  input: WorkspacePage & { readonly since: Date },
): Promise<WorkspaceScope[]> {
  let query = executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['workspaces.org_id as orgId', 'workspaces.id as workspaceId'])
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .where((outer) =>
      outer.or([
        outer.exists(
          outer
            .selectFrom('journey_alert_outcomes')
            .select(sql`1`.as('one'))
            .whereRef('journey_alert_outcomes.org_id', '=', 'workspaces.org_id')
            .whereRef(
              'journey_alert_outcomes.workspace_id',
              '=',
              'workspaces.id',
            )
            .where('journey_alert_outcomes.kind', 'in', ['job', 'outside'])
            .where('journey_alert_outcomes.created_at', '>=', input.since),
        ),
        // A replay that finished is a change the summary lists.
        outer.exists(
          outer
            .selectFrom('journey_alert_stops as stop')
            .select(sql`1`.as('one'))
            .whereRef('stop.org_id', '=', 'workspaces.org_id')
            .whereRef('stop.workspace_id', '=', 'workspaces.id')
            .where('stop.replay_state', 'in', ['explained', 'not_reproduced'])
            .where(replayFinishedAt('stop'), '>=', input.since),
        ),
      ]),
    );
  if (input.after !== null)
    query = query.where('workspaces.id', '>', input.after);
  return query.orderBy('workspaces.id').limit(input.limit).execute();
}

/**
 * When a stop's finished replay finished: the latest end of a judging pass
 * of its runs. The explanation is stored once the last run's pass ends, so
 * no column of its own holds the time.
 */
function replayFinishedAt(alias: string): RawBuilder<Date | null> {
  return sql<Date | null>`(
    select max(pass.ended_at) from simulation_judging_passes pass
    where pass.org_id = ${sql.ref(`${alias}.org_id`)}
      and pass.workspace_id = ${sql.ref(`${alias}.workspace_id`)}
      and pass.run_id = any(${sql.ref(`${alias}.replay_run_ids`)}))`;
}

/** The stops whose replay finished (explained or not reproduced) in `[from, to)`. */
export async function listReplaysFinishedBetween(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly from: Date; readonly to: Date },
): Promise<string[]> {
  const rows = await executor
    .selectFrom('journey_alert_stops as stop')
    .select('stop.id')
    .where('stop.org_id', '=', input.orgId)
    .where('stop.workspace_id', '=', input.workspaceId)
    .where('stop.state', '=', 'open')
    .where('stop.muted', '=', false)
    .where('stop.replay_state', 'in', ['explained', 'not_reproduced'])
    .where(replayFinishedAt('stop'), '>=', input.from)
    .where(replayFinishedAt('stop'), '<', input.to)
    .execute();
  return rows.map((row) => row.id);
}

/** The workspace's name and linking window, while it is live. */
export function findLiveWorkspace(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  return executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['workspaces.name', 'workspaces.journey_window_minutes'])
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * Predict the first useful pass. The pass itself still checks live queue age
 * and unlinked calls. Each journey waits for settlement and its last
 * blocking attempt, including across multiple job stops.
 */
export async function nextAlertDueAt(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly now: Date;
    readonly since: Date;
    /** Exclude overdue candidates at or before this instant (e.g. a pass's start). */
    readonly after?: Date;
    readonly pausedWindows: readonly HiddenJourneyWindow[];
  },
): Promise<Date | null> {
  const settles = sql<Date>`j.last_received_at
    + make_interval(mins => w.journey_window_minutes)
    + case when ${pipelineStorage(executor).queueOnly('w')}
        then ${QUEUE_SETTLE_MARGIN_MS} * interval '1 millisecond' else interval '0' end
    + interval '1 second'`;
  let query = executor
    .selectFrom('linked_journeys as j')
    .innerJoin('workspaces as w', (join) =>
      join
        .onRef('w.org_id', '=', 'j.org_id')
        .onRef('w.id', '=', 'j.workspace_id'),
    )
    .leftJoin('journey_alert_outcomes as o', (join) =>
      join
        .onRef('o.org_id', '=', 'j.org_id')
        .onRef('o.workspace_id', '=', 'j.workspace_id')
        .onRef('o.journey_id', '=', 'j.id'),
    )
    .leftJoinLateral(
      (eb) =>
        eb
          .selectFrom('linked_journey_members as member')
          .innerJoin('workflow_attempts as a', (join) =>
            join
              .onRef('a.org_id', '=', 'member.org_id')
              .onRef('a.workspace_id', '=', 'member.workspace_id')
              .onRef('a.start_event_id', '=', 'member.event_id'),
          )
          .whereRef('member.org_id', '=', 'j.org_id')
          .whereRef('member.workspace_id', '=', 'j.workspace_id')
          .whereRef('member.journey_id', '=', 'j.id')
          .where('a.environment', '=', 'production')
          .where('a.next_evaluation_at', 'is not', null)
          .where((e) =>
            e.or([
              e('o.journey_id', 'is', null),
              e('a.workflow_id', '=', e.ref('o.workflow_id')),
            ]),
          )
          .select((e) => e.fn.max('a.next_evaluation_at').as('deadline'))
          .as('attempt'),
      (join) => join.onTrue(),
    )
    .where('j.org_id', '=', input.orgId)
    .where('j.workspace_id', '=', input.workspaceId)
    .where('w.deleted_at', 'is', null)
    .where('j.actor_kind', '=', 'agent')
    .where('j.last_received_at', '>=', input.since)
    .where((eb) =>
      eb.or([
        eb('o.journey_id', 'is', null),
        eb.and([
          eb('o.result', '=', 'stopped'),
          eb('attempt.deadline', 'is not', null),
        ]),
      ]),
    )
    .groupBy('j.id')
    // PostgreSQL GREATEST ignores a null deadline on a new journey.
    .select(
      sql<Date>`max(greatest(${settles}, attempt.deadline))`.as('eligible_at'),
    );
  for (const window of input.pausedWindows)
    query = query.where((eb) =>
      eb.or([
        eb('j.first_received_at', 'is', null),
        eb('j.first_received_at', '<', window.from),
        eb('j.first_received_at', '>=', window.to),
      ]),
    );
  let outer = executor
    .selectFrom(query.as('journey'))
    .select((eb) => eb.fn.min<Date | null>('journey.eligible_at').as('due'));
  if (input.after !== undefined)
    outer = outer.where('journey.eligible_at', '>', input.after);
  const { due } = await outer.executeTakeFirstOrThrow();
  return due !== null && due < input.now ? input.now : due;
}

/** Where a page of journeys to evaluate starts: after this journey. */
export interface JourneyCursor {
  readonly lastReceivedAt: Date;
  readonly id: string;
}

/**
 * Settled agent journeys whose last step arrived at or after `since`, and
 * which are new or have corrected attempts, oldest first, after `after`.
 */
export function listJourneysToEvaluate(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly now: Date;
    readonly since: Date;
    /** `queueSettledAt`, for a workspace in `clickhouse` mode. */
    readonly queueSettledAt: Date | 'paused';
    readonly after: JourneyCursor | null;
    readonly limit: number;
    /** Billing's spans of `first_received_at` alerts skip (`readAlertPausedJourneyWindows`). */
    readonly pausedWindows: readonly HiddenJourneyWindow[];
  },
) {
  let query = executor
    .selectFrom('linked_journeys')
    .select(['id', 'run_id', 'actor_name', 'end_ms', 'last_received_at'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('actor_kind', '=', 'agent')
    .where(
      'last_received_at',
      '<',
      settledBefore(executor, input.now, input.queueSettledAt, {
        orgId: input.orgId,
        workspaceId: input.workspaceId,
        windowMinutes: sql<number>`(
          select journey_window_minutes from workspaces
          where org_id = ${input.orgId} and id = ${input.workspaceId}
        )`,
      }),
    )
    .where('last_received_at', '>=', input.since)
    .innerJoin(
      sql<{ corrections: AttemptCorrection[] }>`lateral (
        select coalesce(array_agg(row_to_json(c)), '{}'::json[]) as corrections
        from (${corrections}) c
      )`.as('corr'),
      (join) => join.onTrue(),
    )
    .where((eb) =>
      eb.or([
        eb.not(
          eb.exists(
            eb
              .selectFrom('journey_alert_outcomes as outcome')
              .select(sql`1`.as('one'))
              .whereRef('outcome.org_id', '=', 'linked_journeys.org_id')
              .whereRef(
                'outcome.workspace_id',
                '=',
                'linked_journeys.workspace_id',
              )
              .whereRef('outcome.journey_id', '=', 'linked_journeys.id'),
          ),
        ),
        sql<boolean>`cardinality(corr.corrections) > 0`,
      ]),
    )
    .select(sql<AttemptCorrection[]>`corr.corrections`.as('corrections'));
  for (const window of input.pausedWindows)
    query = query.where((eb) =>
      eb.or([
        eb('first_received_at', 'is', null),
        eb('first_received_at', '<', window.from),
        eb('first_received_at', '>=', window.to),
      ]),
    );
  const { after } = input;
  if (after !== null)
    query = query.where((eb) =>
      eb.or([
        eb('last_received_at', '>', after.lastReceivedAt),
        eb.and([
          eb('last_received_at', '=', after.lastReceivedAt),
          eb('id', '>', after.id),
        ]),
      ]),
    );
  return query
    .orderBy('last_received_at')
    .orderBy('id')
    .limit(input.limit)
    .execute();
}

/**
 * Of these journeys, the ones still stored, with the run that stored each and
 * its last step's arrival, under a shared lock: the linker cannot delete or
 * replace them until the caller's transaction commits.
 */
export function shareStoredJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
) {
  return executor
    .selectFrom('linked_journeys')
    .select(['id', 'run_id', 'last_received_at'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', sql<string>`any(${input.journeyIds}::text[])`)
    .forShare()
    .execute();
}

/** One live workflow's version in use (`versionInUseOf`), if it has one. */
export function findJobInUse(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly workflowId: string },
) {
  return executor
    .selectFrom('workflows')
    .innerJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'workflows')
          .select(['in_use.id', 'in_use.content'])
          .as('in_use'),
      (join) => join.onTrue(),
    )
    .select([
      'workflows.id as workflowId',
      'workflows.title',
      'in_use.id as workflowVersionId',
      'in_use.content',
    ])
    .where('workflows.org_id', '=', input.orgId)
    .where('workflows.workspace_id', '=', input.workspaceId)
    .where('workflows.id', '=', input.workflowId)
    .where('workflows.deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * Each live workflow's version in use (`versionInUseOf`): the workspace's
 * jobs. Its content is returned as stored; a version with no steps is left
 * out of the alert jobs by its reader.
 */
export function listJobsInUse(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  return executor
    .selectFrom('workflows')
    .innerJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'workflows')
          .select(['in_use.id', 'in_use.content'])
          .as('in_use'),
      (join) => join.onTrue(),
    )
    .select([
      'workflows.id as workflowId',
      'workflows.title',
      'in_use.id as workflowVersionId',
      'in_use.content',
    ])
    .where('workflows.org_id', '=', scope.orgId)
    .where('workflows.workspace_id', '=', scope.workspaceId)
    .where('workflows.deleted_at', 'is', null)
    .orderBy('workflows.created_at')
    .orderBy('workflows.id')
    .execute();
}

/** Titles of these workflows, live or not: a stop names its job by them. */
export function listWorkflowTitles(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly workflowIds: readonly string[] },
) {
  if (input.workflowIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('workflows')
    .select(['id', 'title'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', 'in', input.workflowIds)
    .execute();
}

/** Production attempts whose start event is one of these events. */
export function listProductionAttempts(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
) {
  return executor
    .selectFrom('workflow_attempts')
    .select([
      'workflow_id as workflowId',
      'start_event_id as startEventId',
      'next_evaluation_at as nextEvaluationAt',
      'state',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('environment', '=', 'production')
    .where('start_event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .execute();
}

/**
 * A stop as the pass names it: `(job, step)`, or `(outside, host and
 * answer)` stored with the surface of the failed call that first made it.
 */
export interface StopRow {
  readonly kind: 'job' | 'outside';
  readonly workflowId: string | null;
  readonly entrySurface: JourneyAlertEntrySurface | null;
  readonly stopKey: string;
  readonly firstJourneyId: string;
  readonly firstSeenAt: Date;
}

/**
 * Inserts the stops not yet stored; returns the ones this call inserted,
 * the new stops. A stop another pass stored first stays as it was.
 */
export function insertNewStops(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  stops: readonly StopRow[],
) {
  if (stops.length === 0) return Promise.resolve([]);
  return executor
    .insertInto('journey_alert_stops')
    .values(
      stops.map((stop) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        kind: stop.kind,
        workflow_id: stop.workflowId,
        entry_surface: stop.entrySurface,
        stop_key: stop.stopKey,
        first_journey_id: stop.firstJourneyId,
        first_seen_at: stop.firstSeenAt,
      })),
    )
    .onConflict((conflict) =>
      conflict.constraint('journey_alert_stops_stop_unique').doNothing(),
    )
    .returning('id')
    .execute();
}

/** Whether the pass has evaluated any of the workspace's journeys yet. */
export async function hasOutcomes(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('journey_alert_outcomes')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** The database's clock: what a stop's `created_at` is compared with. */
export async function readDatabaseNow(
  executor: DatabaseExecutor,
): Promise<Date> {
  const row = await executor
    .selectNoFrom(sql<Date>`statement_timestamp()`.as('now'))
    .executeTakeFirstOrThrow();
  return row.now;
}

/** The workspace's stops stored at or after `since`, oldest first. */
export function listStopsStoredSince(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly since: Date },
) {
  return executor
    .selectFrom('journey_alert_stops')
    .select(['id', 'kind', 'stop_key'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('created_at', '>=', input.since)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

function scopedStops(executor: DatabaseExecutor, scope: WorkspaceScope) {
  return executor
    .selectFrom('journey_alert_stops')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
}

const stopEvidenceFields = [
  'id',
  'kind',
  'workflow_id',
  'entry_surface',
  'stop_key',
  'first_journey_id',
  'first_seen_at',
  'replay_state',
  'replay_reason',
  'replay_explanation',
] as const;

const stopStatusFields = ['state', 'muted'] as const;

const stopNumber =
  sql<number>`row_number() over (order by created_at, id)::integer`.as(
    'number',
  );

/** Every stop of the workspace, numbered before filtering in the table view. */
export function listStops(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  numbered: boolean,
) {
  return scopedStops(executor, scope)
    .select(stopStatusFields)
    .select(stopEvidenceFields)
    .$if(numbered, (query) => query.select(stopNumber))
    .execute();
}

/**
 * The stored ids of these stops, oldest first: a job stop by its job and
 * step, an outside group by its host and answer whatever its surface
 * (decision 6).
 */
export function findStopIds(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  stops: readonly Pick<StopRow, 'kind' | 'workflowId' | 'stopKey'>[],
) {
  if (stops.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('journey_alert_stops')
    .select(['id', 'kind', 'workflow_id', 'stop_key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where((eb) =>
      eb.or(
        stops.map((stop) =>
          eb.and([
            eb('kind', '=', stop.kind),
            stop.workflowId === null
              ? eb('workflow_id', 'is', null)
              : eb('workflow_id', '=', stop.workflowId),
            eb('stop_key', '=', stop.stopKey),
          ]),
        ),
      ),
    )
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

/** These stops of the workspace. */
export function listStopsByIds(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly stopIds: readonly string[] },
) {
  if (input.stopIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('journey_alert_stops')
    .select([
      'id',
      'kind',
      'workflow_id',
      'entry_surface',
      'stop_key',
      'first_seen_at',
      'first_journey_id',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', 'in', input.stopIds)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

type StopScope = WorkspaceScope & { readonly stopId: string };

export function findStop(executor: DatabaseExecutor, input: StopScope) {
  return scopedStops(executor, input)
    .select(stopEvidenceFields)
    .where('id', '=', input.stopId)
    .executeTakeFirst();
}

export function findNumberedStop(executor: DatabaseExecutor, input: StopScope) {
  return executor
    .selectFrom(
      scopedStops(executor, input)
        .select(stopEvidenceFields)
        .select(stopStatusFields)
        .select(stopNumber)
        .as('numbered'),
    )
    .select(stopEvidenceFields)
    .select(stopStatusFields)
    .select('number')
    .where('id', '=', input.stopId)
    .executeTakeFirst();
}

export function lockStopStatus(executor: DatabaseExecutor, input: StopScope) {
  return scopedStops(executor, input)
    .select(stopStatusFields)
    .where('id', '=', input.stopId)
    .forNoKeyUpdate()
    .executeTakeFirst();
}

export function updateStopState(
  executor: DatabaseExecutor,
  input: StopScope,
  state: JourneyAlertStopState,
) {
  return executor
    .updateTable('journey_alert_stops')
    .set({ state })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.stopId)
    .where('state', '=', state === 'open' ? 'resolved' : 'open')
    .returning(stopStatusFields)
    .executeTakeFirst();
}

export function updateStopMuted(
  executor: DatabaseExecutor,
  input: StopScope,
  muted: boolean,
) {
  return executor
    .updateTable('journey_alert_stops')
    .set({ muted })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.stopId)
    .where('muted', '=', !muted)
    .returning(stopStatusFields)
    .executeTakeFirst();
}

export interface OutcomeRow {
  readonly journeyId: string;
  readonly kind: JourneyAlertOutcomeKind;
  readonly workflowId: string | null;
  readonly workflowVersionId: string | null;
  readonly result: JourneyAlertResult | null;
  readonly stopId: string | null;
  readonly answer: string | null;
  readonly endedAt: Date;
}

/** Preserve the original job version and timestamps when resolving a stop. */
export async function insertOutcomes(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  outcomes: readonly OutcomeRow[],
): Promise<void> {
  if (outcomes.length === 0) return;
  await executor
    .insertInto('journey_alert_outcomes')
    .values(
      outcomes.map((outcome) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        journey_id: outcome.journeyId,
        kind: outcome.kind,
        workflow_id: outcome.workflowId,
        workflow_version_id: outcome.workflowVersionId,
        result: outcome.result,
        stop_id: outcome.stopId,
        answer: outcome.answer,
        ended_at: outcome.endedAt,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .constraint('journey_alert_outcomes_journey_job_unique')
        .doUpdateSet((eb) => ({
          result: eb.ref('excluded.result'),
          answer: eb.ref('excluded.answer'),
          stop_id: eb.ref('excluded.stop_id'),
        }))
        .where('journey_alert_outcomes.org_id', '=', scope.orgId)
        .where('journey_alert_outcomes.workspace_id', '=', scope.workspaceId)
        .where('journey_alert_outcomes.result', '=', 'stopped')
        .where((eb) =>
          eb.or([
            eb('excluded.result', '=', 'finished'),
            eb.and([
              eb('journey_alert_outcomes.answer', '=', 'unknown'),
              eb('excluded.answer', '=', 'failed'),
            ]),
          ]),
        ),
    )
    .execute();
}

/**
 * Which outcomes a read counts. `ended`: by the journey's end, a period and
 * the one of the same length before it (the Alerts page). `stored`: by when
 * the pass stored the outcome, leaving out journeys that ended before the
 * period's start minus the workspace's window (the daily summary, decision
 * 8). `all`: every outcome, with no period (a first alert's "so far").
 */
export type OutcomeWindow =
  | ({ readonly by: 'ended' } & PeriodBounds)
  | ({ readonly by: 'stored'; readonly windowMinutes: number } & PeriodBounds)
  | { readonly by: 'all' };

/** A period, and the one of the same length before it. */
export interface PeriodBounds {
  readonly previousFrom: Date;
  readonly from: Date;
  readonly to: Date;
}

/** Outcome rows in either period of the window, under `alias`. */
function inEither(window: OutcomeWindow, alias: string): RawBuilder<boolean> {
  const ended = sql.ref(`${alias}.ended_at`);
  const created = sql.ref(`${alias}.created_at`);
  switch (window.by) {
    case 'all':
      return sql<boolean>`true`;
    case 'ended':
      return sql<boolean>`(${ended} >= ${window.previousFrom} and ${ended} < ${window.to})`;
    case 'stored':
      return sql<boolean>`(
        ${created} >= ${window.previousFrom} and ${created} < ${window.to}
        and ${ended} >= (
          case when ${created} >= ${window.from}
            then ${window.from}::timestamptz else ${window.previousFrom}::timestamptz end
        ) - make_interval(mins => ${window.windowMinutes})
      )`;
  }
}

/** Of the rows `inEither` keeps, whether one is in the later period. */
function inLater(window: OutcomeWindow, alias: string): RawBuilder<boolean> {
  switch (window.by) {
    case 'all':
      return sql<boolean>`true`;
    case 'ended':
      return sql<boolean>`${sql.ref(`${alias}.ended_at`)} >= ${window.from}`;
    case 'stored':
      return sql<boolean>`${sql.ref(`${alias}.created_at`)} >= ${window.from}`;
  }
}

/** Outcome rows of the later period only. */
function inCurrent(window: OutcomeWindow, alias: string): RawBuilder<boolean> {
  return sql<boolean>`(${inEither(window, alias)} and ${inLater(window, alias)})`;
}

/** The outcome reads `stopIds` narrows to those stops, the badge's. */
export type OutcomeCountInput = WorkspaceScope & {
  readonly window: OutcomeWindow;
  readonly stopIds?: readonly string[];
};

/**
 * Outcomes counted in both periods: per job, result and stop with its
 * answer, and per outside stop and probe. `current` is whether the rows
 * are in the later period.
 */
export async function countOutcomes(
  executor: DatabaseExecutor,
  input: OutcomeCountInput,
) {
  const rows = await executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('linked_journeys as journey', (join) =>
      join
        .onRef('journey.org_id', '=', 'outcome.org_id')
        .onRef('journey.workspace_id', '=', 'outcome.workspace_id')
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      'outcome.kind',
      'outcome.workflow_id',
      'outcome.result',
      'outcome.stop_id',
      'outcome.answer',
      inLater(input.window, 'outcome').as('current'),
      sql<string>`count(*)`.as('count'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('journey.org_id', '=', input.orgId)
    .where('journey.workspace_id', '=', input.workspaceId)
    .where('journey.actor_kind', '=', 'agent')
    .where('outcome.kind', '<>', 'none')
    .where(inEither(input.window, 'outcome'))
    .$if(input.stopIds !== undefined, (query) =>
      query.where(
        sql<boolean>`outcome.stop_id = any(${input.stopIds ?? []}::uuid[])`,
      ),
    )
    .groupBy([
      'outcome.kind',
      'outcome.workflow_id',
      'outcome.result',
      'outcome.stop_id',
      'outcome.answer',
      // By position: the period's bound is a parameter, which PostgreSQL
      // does not match to the same expression in the select list.
      sql`6`,
    ])
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/**
 * Whether a read that joins an outcome or a stop to its journey also keeps
 * the rows whose journey PostgreSQL no longer holds: in `clickhouse_settled`
 * the hot-window prune moves a settled journey to ClickHouse, and its
 * outcomes stay. The caller reads those journeys from ClickHouse
 * (`settled-journeys.ts`); every other read keeps only stored journeys.
 */
export interface UnstoredRead {
  readonly includeUnstored?: boolean;
}

/**
 * Only rows whose journey PostgreSQL holds and is an agent's, unless the read
 * asks for those whose journey it no longer holds too, which the caller keeps
 * only where ClickHouse holds an agent's journey; a literal, so the planner
 * reads the left join as an inner one when it does not.
 */
function storedAgentOnly(input: UnstoredRead): RawBuilder<boolean> {
  return sql<boolean>`(${sql.lit(input.includeUnstored === true)} or journey.id is not null)
    and (journey.id is null or journey.actor_kind = 'agent')`;
}

/**
 * The outcomes a count of who walked them reads whose journey PostgreSQL no
 * longer holds, with the columns those counts group by: the later period's
 * stopped ones (`stopped`, as `countStoppedAgents`) or job ones (`jobs`, as
 * `countJobAgents`), one stop's in a span (`stop`, as
 * `countSingleStopAgents`), or one job's finished ones in a span
 * (`finished`, as `countJobFinishedAgents`).
 */
export type UnstoredOutcomes =
  | { readonly which: 'stopped' | 'jobs'; readonly window: OutcomeWindow }
  | {
      readonly which: 'stop';
      readonly stopId: string;
      readonly from: Date;
      readonly to: Date;
    }
  | {
      readonly which: 'finished';
      readonly workflowId: string;
      readonly from: Date;
      readonly to: Date;
    };

export function listUnstoredOutcomes(
  executor: DatabaseExecutor,
  input: WorkspaceScope & UnstoredOutcomes,
) {
  let query = executor
    .selectFrom('journey_alert_outcomes as outcome')
    .select([
      'outcome.journey_id',
      'outcome.workflow_id',
      'outcome.result',
      'outcome.stop_id',
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId);
  switch (input.which) {
    case 'stopped':
      query = query
        .where('outcome.kind', '<>', 'none')
        .where('outcome.stop_id', 'is not', null)
        .where(inCurrent(input.window, 'outcome'));
      break;
    case 'jobs':
      query = query
        .where('outcome.kind', '=', 'job')
        .where(inCurrent(input.window, 'outcome'));
      break;
    case 'stop':
      query = query
        .where('outcome.stop_id', '=', input.stopId)
        .where('outcome.ended_at', '>=', input.from)
        .where('outcome.ended_at', '<', input.to);
      break;
    case 'finished':
      query = query
        .where('outcome.kind', '=', 'job')
        .where('outcome.workflow_id', '=', input.workflowId)
        .where('outcome.result', '=', 'finished')
        .where('outcome.ended_at', '>=', input.from)
        .where('outcome.ended_at', '<', input.to);
      break;
  }
  return query.where(notStored(input)).execute();
}

/** An outcome whose journey PostgreSQL no longer holds. */
function notStored(scope: WorkspaceScope): RawBuilder<boolean> {
  return sql<boolean>`not exists (
    select 1 from linked_journeys journey
    where journey.org_id = ${scope.orgId}
      and journey.workspace_id = ${scope.workspaceId}
      and journey.id = outcome.journey_id
  )`;
}

/**
 * A page of these stops' outcomes whose journey PostgreSQL no longer holds,
 * per stop in the order the earliest (`asc`) or latest (`desc`) stop
 * journey is chosen by: by end, then journey id. Each stop's rows ranked
 * after `offset` and up to `offset + perStop`.
 */
export async function listUnstoredStopOutcomes(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly stopIds: readonly string[];
    readonly order: 'asc' | 'desc';
    readonly offset: number;
    readonly perStop: number;
  },
) {
  if (input.stopIds.length === 0) return [];
  const direction = sql.raw(input.order);
  const { rows } = await sql<{
    stop_id: string;
    journey_id: string;
    ended_at: Date;
  }>`
    select stop_id, journey_id, ended_at from (
      select outcome.stop_id, outcome.journey_id, outcome.ended_at,
        row_number() over (
          partition by outcome.stop_id
          order by outcome.ended_at ${direction}, outcome.journey_id ${direction}
        ) as rank
      from journey_alert_outcomes outcome
      where outcome.org_id = ${input.orgId}
        and outcome.workspace_id = ${input.workspaceId}
        and outcome.stop_id = any(${input.stopIds}::uuid[])
        and ${notStored(input)}
    ) ranked
    where rank > ${input.offset} and rank <= ${input.offset + input.perStop}
    order by stop_id, rank
  `.execute(executor);
  return rows;
}

/**
 * The outcomes `countOutcomes` counts whose journey PostgreSQL no longer
 * holds, each with the columns it groups by.
 */
export function listUnstoredCountedOutcomes(
  executor: DatabaseExecutor,
  input: OutcomeCountInput,
) {
  return executor
    .selectFrom('journey_alert_outcomes as outcome')
    .select([
      'outcome.journey_id',
      'outcome.kind',
      'outcome.workflow_id',
      'outcome.result',
      'outcome.stop_id',
      'outcome.answer',
      inLater(input.window, 'outcome').as('current'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('outcome.kind', '<>', 'none')
    .where(inEither(input.window, 'outcome'))
    .$if(input.stopIds !== undefined, (query) =>
      query.where(
        sql<boolean>`outcome.stop_id = any(${input.stopIds ?? []}::uuid[])`,
      ),
    )
    .where(notStored(input))
    .execute();
}

/**
 * The stopped outcomes `countStoppedPerDay` counts whose journey PostgreSQL
 * no longer holds, each with its stop and the UTC day the journey ended.
 */
export function listUnstoredStoppedDays(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
) {
  return executor
    .selectFrom('journey_alert_outcomes as outcome')
    .select([
      'outcome.journey_id',
      'outcome.stop_id',
      sql<string>`to_char(outcome.ended_at at time zone 'UTC', 'YYYY-MM-DD')`.as(
        'day',
      ),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('outcome.kind', '<>', 'none')
    .where('outcome.stop_id', 'is not', null)
    .where(inCurrent(input.window, 'outcome'))
    .where(notStored(input))
    .execute();
}

/**
 * The stopped journeys of one stop in `[from, to)`, by agent, model, and
 * whether every step was proven. Uses `journey_alert_outcomes_stop_idx`.
 */
export async function countSingleStopAgents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly stopId: string;
    readonly from: Date;
    readonly to: Date;
  },
) {
  const rows = await executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('linked_journeys as journey', (join) =>
      join
        .onRef('journey.org_id', '=', 'outcome.org_id')
        .onRef('journey.workspace_id', '=', 'outcome.workspace_id')
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      'journey.actor_model as model',
      sql<boolean>`journey.inferred = 0 and journey.ambiguous = 0`.as('proven'),
      sql<string>`count(*)`.as('count'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('journey.org_id', '=', input.orgId)
    .where('journey.workspace_id', '=', input.workspaceId)
    .where('journey.actor_kind', '=', 'agent')
    .where('outcome.stop_id', '=', input.stopId)
    .where('outcome.ended_at', '>=', input.from)
    .where('outcome.ended_at', '<', input.to)
    .groupBy([
      sql`coalesce(journey.actor_harness, journey.actor_name)`,
      'journey.actor_model',
      sql`journey.inferred = 0 and journey.ambiguous = 0`,
    ])
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/**
 * The agents that finished one job in `[from, to)`, by agent and model.
 * Uses `journey_alert_outcomes_active_period_idx`.
 */
export async function countJobFinishedAgents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly workflowId: string;
    readonly from: Date;
    readonly to: Date;
  },
) {
  const rows = await executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('linked_journeys as journey', (join) =>
      join
        .onRef('journey.org_id', '=', 'outcome.org_id')
        .onRef('journey.workspace_id', '=', 'outcome.workspace_id')
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      'journey.actor_model as model',
      sql<string>`count(*)`.as('count'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('journey.org_id', '=', input.orgId)
    .where('journey.workspace_id', '=', input.workspaceId)
    .where('journey.actor_kind', '=', 'agent')
    .where('outcome.kind', '=', 'job')
    .where('outcome.workflow_id', '=', input.workflowId)
    .where('outcome.result', '=', 'finished')
    .where('outcome.ended_at', '>=', input.from)
    .where('outcome.ended_at', '<', input.to)
    .groupBy([
      sql`coalesce(journey.actor_harness, journey.actor_name)`,
      'journey.actor_model',
    ])
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/**
 * The stopped journeys of the later period, per stop, by who walked them:
 * agent (harness where named, else actor), model, and whether every step
 * was proven.
 */
export async function countStoppedAgents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
) {
  const rows = await executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('linked_journeys as journey', (join) =>
      join
        .onRef('journey.org_id', '=', 'outcome.org_id')
        .onRef('journey.workspace_id', '=', 'outcome.workspace_id')
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      'outcome.stop_id',
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      'journey.actor_model as model',
      sql<boolean>`journey.inferred = 0 and journey.ambiguous = 0`.as('proven'),
      sql<string>`count(*)`.as('count'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('journey.org_id', '=', input.orgId)
    .where('journey.workspace_id', '=', input.workspaceId)
    .where('journey.actor_kind', '=', 'agent')
    .where('outcome.kind', '<>', 'none')
    .where('outcome.stop_id', 'is not', null)
    .where(inCurrent(input.window, 'outcome'))
    .groupBy([
      'outcome.stop_id',
      sql`coalesce(journey.actor_harness, journey.actor_name)`,
      'journey.actor_model',
      sql`journey.inferred = 0 and journey.ambiguous = 0`,
    ])
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/** Stopped journeys of the later period per stop per UTC day the journey ended. */
export async function countStoppedPerDay(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
) {
  const rows = await executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('linked_journeys as journey', (join) =>
      join
        .onRef('journey.org_id', '=', 'outcome.org_id')
        .onRef('journey.workspace_id', '=', 'outcome.workspace_id')
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      'outcome.stop_id',
      sql<string>`to_char(outcome.ended_at at time zone 'UTC', 'YYYY-MM-DD')`.as(
        'day',
      ),
      sql<string>`count(*)`.as('count'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('journey.org_id', '=', input.orgId)
    .where('journey.workspace_id', '=', input.workspaceId)
    .where('journey.actor_kind', '=', 'agent')
    .where('outcome.kind', '<>', 'none')
    .where('outcome.stop_id', 'is not', null)
    .where(inCurrent(input.window, 'outcome'))
    .groupBy([
      'outcome.stop_id',
      sql`to_char(outcome.ended_at at time zone 'UTC', 'YYYY-MM-DD')`,
    ])
    .orderBy(sql`2`)
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/**
 * A page of the journeys that stopped at a stop in the period, the latest
 * first, after the journey `after` names.
 */
export function listStopJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    UnstoredRead & {
      readonly stopId: string;
      readonly from: Date;
      readonly to: Date;
      readonly after: TimestampTextCursor | null;
      readonly limit: number;
    },
) {
  let query = executor
    .selectFrom('journey_alert_outcomes as outcome')
    .leftJoin('linked_journeys as journey', (join) =>
      join
        .on('journey.org_id', '=', input.orgId)
        .on('journey.workspace_id', '=', input.workspaceId)
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      'outcome.journey_id',
      'outcome.ended_at',
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      sql<boolean>`journey.id is not null`.as('stored'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where(storedAgentOnly(input))
    .where('outcome.stop_id', '=', input.stopId)
    .where('outcome.ended_at', '>=', input.from)
    .where('outcome.ended_at', '<', input.to);
  const { after } = input;
  if (after !== null)
    query = query.where((eb) =>
      eb.or([
        eb('outcome.ended_at', '<', after.at),
        eb.and([
          eb('outcome.ended_at', '=', after.at),
          eb('outcome.journey_id', '<', after.key),
        ]),
      ]),
    );
  return query
    .orderBy('outcome.ended_at', 'desc')
    .orderBy('outcome.journey_id', 'desc')
    .limit(input.limit)
    .execute();
}

/**
 * The journeys counted in jobs in the later period, per job, by who walked
 * them (harness where named, else actor, and model), whether they finished,
 * the stop of those that did not, and whether every step was proven.
 */
export async function countJobAgents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly window: OutcomeWindow },
) {
  const rows = await executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('linked_journeys as journey', (join) =>
      join
        .onRef('journey.org_id', '=', 'outcome.org_id')
        .onRef('journey.workspace_id', '=', 'outcome.workspace_id')
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .select([
      'outcome.workflow_id',
      'outcome.result',
      'outcome.stop_id',
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      'journey.actor_model as model',
      sql<boolean>`journey.inferred = 0 and journey.ambiguous = 0`.as('proven'),
      sql<string>`count(*)`.as('count'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('journey.org_id', '=', input.orgId)
    .where('journey.workspace_id', '=', input.workspaceId)
    .where('journey.actor_kind', '=', 'agent')
    .where('outcome.kind', '=', 'job')
    .where(inCurrent(input.window, 'outcome'))
    .groupBy([
      'outcome.workflow_id',
      'outcome.result',
      'outcome.stop_id',
      sql`coalesce(journey.actor_harness, journey.actor_name)`,
      'journey.actor_model',
      sql`journey.inferred = 0 and journey.ambiguous = 0`,
    ])
    .execute();
  return rows.map((row) => ({ ...row, count: Number(row.count) }));
}

/**
 * The workflow versions these stops' outcomes were counted against, the
 * latest first: a step no longer in the version in use is named by them.
 */
export function listStopVersions(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly stopIds: readonly string[] },
) {
  if (input.stopIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('journey_alert_outcomes as outcome')
    .innerJoin('workflow_versions as version', (join) =>
      join
        .onRef('version.org_id', '=', 'outcome.org_id')
        .onRef('version.workspace_id', '=', 'outcome.workspace_id')
        .onRef('version.id', '=', 'outcome.workflow_version_id'),
    )
    .select(['outcome.stop_id', 'version.version', 'version.content'])
    .distinct()
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where('version.org_id', '=', input.orgId)
    .where('version.workspace_id', '=', input.workspaceId)
    .where('outcome.stop_id', 'in', input.stopIds)
    .orderBy('version.version', 'desc')
    .execute();
}

/**
 * Per stop, the agent of the journey that raised its first alert
 * (`first_journey_id`), as stored; a stop whose first journey the linker has
 * since replaced has no row.
 */
export function listStopFirstJourneyAgents(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    UnstoredRead & { readonly stopIds: readonly string[] },
) {
  return executor
    .selectFrom('journey_alert_stops as stop')
    .leftJoin('linked_journeys as journey', (join) =>
      join
        .on('journey.org_id', '=', input.orgId)
        .on('journey.workspace_id', '=', input.workspaceId)
        .onRef('journey.id', '=', 'stop.first_journey_id'),
    )
    .select([
      'stop.id as stop_id',
      'stop.first_journey_id as journey_id',
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      sql<boolean>`journey.id is not null`.as('stored'),
    ])
    .where('stop.org_id', '=', input.orgId)
    .where('stop.workspace_id', '=', input.workspaceId)
    .where(storedAgentOnly(input))
    .where('stop.id', 'in', input.stopIds)
    .execute();
}

/**
 * Per stop, the earliest stored journey that stopped there: the one that
 * raised its first alert, or what the linker made of it since.
 */
export function listEarliestStopJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    UnstoredRead & { readonly stopIds: readonly string[] },
) {
  if (input.stopIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('journey_alert_outcomes as outcome')
    .leftJoin('linked_journeys as journey', (join) =>
      join
        .on('journey.org_id', '=', input.orgId)
        .on('journey.workspace_id', '=', input.workspaceId)
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .distinctOn('outcome.stop_id')
    .select([
      'outcome.stop_id',
      'outcome.journey_id',
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      sql<string | null>`journey.actor_model`.as('model'),
      'outcome.ended_at',
      sql<boolean>`journey.id is not null`.as('stored'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where(storedAgentOnly(input))
    .where('outcome.stop_id', 'in', input.stopIds)
    .orderBy('outcome.stop_id')
    .orderBy('outcome.ended_at')
    .orderBy('outcome.journey_id')
    .execute();
}

const SIMULATION_AGENT_ALIASES: Readonly<Record<string, string>> = {
  'cursor-agent': 'cursor',
};

/**
 * Normalizes a live journey's agent/harness name or a catalogue agent name so
 * `Claude Code` matches `claude-code` and `cursor-agent` matches `cursor`.
 */
export function normalizeSimulationAgentName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  return SIMULATION_AGENT_ALIASES[slug] ?? slug;
}

/** Of these names, normalized, the ones an undeleted catalogue agent matches. */
export async function listSimulationAgentNames(
  executor: DatabaseExecutor,
  names: readonly string[],
): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const wanted = new Set(names.map(normalizeSimulationAgentName));
  // The catalogue is platform data with no tenant (catalogue-repository.ts).
  const rows = await executor
    .selectFrom('simulation_agents')
    .select(['name', 'display_name'])
    .where('deleted_at', 'is', null)
    .execute();
  const matched = new Set<string>();
  for (const row of rows) {
    for (const candidate of [row.name, row.display_name]) {
      const normalized = normalizeSimulationAgentName(candidate);
      if (wanted.has(normalized)) matched.add(normalized);
    }
  }
  return matched;
}

/** Records the replay decisions on stops whose replay is not yet decided, in one statement. */
export async function decideStopReplays(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  decisions: readonly {
    readonly stopId: string;
    readonly reason: JourneyAlertReplayReason;
  }[],
): Promise<void> {
  if (decisions.length === 0) return;
  await sql`
    update journey_alert_stops stop
    set replay_state = 'not_possible', replay_reason = decision.reason
    from unnest(
      ${decisions.map((each) => each.stopId)}::uuid[],
      ${decisions.map((each) => each.reason)}::journey_alert_replay_reason[]
    ) as decision(id, reason)
    where stop.org_id = ${scope.orgId}
      and stop.workspace_id = ${scope.workspaceId}
      and stop.id = decision.id
      and stop.replay_state is null
  `.execute(executor);
}

/**
 * Records where the message listing these stops went, or that it could not:
 * every stop it lists holds its channel and `ts`, for the thread reply
 * (decision 7).
 */
export async function recordStopsSlack(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly stopIds: readonly string[];
    readonly state: Exclude<JourneyAlertSlackState, 'not_sent'>;
    readonly channelId: string | null;
    readonly ts: string | null;
  },
): Promise<void> {
  if (input.stopIds.length === 0) return;
  await executor
    .updateTable('journey_alert_stops')
    .set({
      slack_state: input.state,
      slack_channel_id: input.channelId,
      slack_ts: input.ts,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', 'in', input.stopIds)
    .execute();
}

/** The workspace's connected Slack and its alert channel, when one is picked. */
export function findSlackAlertConnection(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  return executor
    .selectFrom('integration_connections')
    .select([
      'id',
      'external_id',
      'access_token',
      'refresh_token',
      'access_token_expires_at',
      'alert_channel_id',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('provider', '=', 'slack')
    .where('status', '=', 'connected')
    .where('alert_channel_id', 'is not', null)
    .executeTakeFirst();
}

/**
 * The organization's active Admins whose own journey-alert email switch is
 * on: the people `listEffectiveAdminEmails` names, less
 * those who turned the emails off.
 */
export async function listJourneyAlertEmails(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<string[]> {
  const rows = await executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select('users.email')
    .where('organization_memberships.org_id', '=', orgId)
    .where('organization_memberships.role', '=', 'admin')
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.journey_alert_emails', '=', true)
    .where('users.status', '=', 'active')
    .execute();
  return rows.map((row) => row.email);
}

/**
 * The ids of open, unmuted stops stored after `after`, every one when it is
 * null, a job's sign-in stops (`sign_in:<step>`, decision 3) left out.
 * Stored, not first seen: a stop the pass stores today may name a journey
 * that ended days ago, and is still new to someone who opened Alerts since.
 */
export async function listStopIdsStoredAfter(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly after: Date | null },
): Promise<string[]> {
  let query = executor
    .selectFrom('journey_alert_stops')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('state', '=', 'open')
    .where('muted', '=', false)
    .where((eb) =>
      eb.or([
        eb('kind', '=', 'outside'),
        sql<boolean>`stop_key not like 'sign\\_in:%'`,
      ]),
    );
  if (input.after !== null) query = query.where('created_at', '>', input.after);
  const rows = await query.execute();
  return rows.map((row) => row.id);
}

/** The member's own alert fields. */
export function findMemberAlertFields(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly membershipId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .select(['alerts_seen_at', 'journey_alert_emails'])
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.membershipId)
    .where('status', '=', 'active')
    .executeTakeFirst();
}

export function markAlertsSeen(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly membershipId: string;
    readonly at: Date;
  },
) {
  return executor
    .updateTable('organization_memberships')
    .set({ alerts_seen_at: input.at })
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.membershipId)
    .where('status', '=', 'active')
    .returning('alerts_seen_at')
    .executeTakeFirst();
}

export function setJourneyAlertEmails(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly membershipId: string;
    readonly enabled: boolean;
  },
) {
  return executor
    .updateTable('organization_memberships')
    .set({ journey_alert_emails: input.enabled })
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.membershipId)
    .where('status', '=', 'active')
    .returning('journey_alert_emails')
    .executeTakeFirst();
}

/** Per stop, the latest stored journey that stopped there. */
export function listLatestStopJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    UnstoredRead & { readonly stopIds: readonly string[] },
) {
  if (input.stopIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('journey_alert_outcomes as outcome')
    .leftJoin('linked_journeys as journey', (join) =>
      join
        .on('journey.org_id', '=', input.orgId)
        .on('journey.workspace_id', '=', input.workspaceId)
        .onRef('journey.id', '=', 'outcome.journey_id'),
    )
    .distinctOn('outcome.stop_id')
    .select([
      'outcome.stop_id',
      'outcome.journey_id',
      'outcome.ended_at',
      sql<
        string | null
      >`coalesce(journey.actor_harness, journey.actor_name)`.as('agent'),
      sql<boolean>`journey.id is not null`.as('stored'),
    ])
    .where('outcome.org_id', '=', input.orgId)
    .where('outcome.workspace_id', '=', input.workspaceId)
    .where(storedAgentOnly(input))
    .where('outcome.stop_id', 'in', input.stopIds)
    .orderBy('outcome.stop_id')
    .orderBy('outcome.ended_at', 'desc')
    .orderBy('outcome.journey_id', 'desc')
    .execute();
}
