import type { StoredRecordingSummary } from './recording-summary.js';
import {
  SAVED_SIGN_IN_STALE,
  type SimulationArtifactKind,
  type SimulationRunEnding,
  type SimulationStage,
} from '@agentrail/contracts';
import {
  sql,
  type DatabaseExecutor,
  type SimulationExecutionCloser,
} from '@agentrail/db';

import type { StoredParts } from './record-parts.js';
import { runBrowserSetup } from './run-repository.js';

/**
 * Kysely queries over `simulation_executions` and its two children.
 *
 * An execution row is written when a run is claimed and closed when that
 * attempt ends. It is never overwritten by a later attempt: a host that dies
 * after the agent started leaves a row saying so, with its cause and whatever
 * it managed to record, and the next attempt is a new row beside it.
 */

/**
 * The runs back, each carrying the attempt number its next execution takes.
 *
 * It returns the runs rather than a lookup table on purpose: a map would make
 * every caller write `?? 1` for a key that is present by construction, and a
 * fallback like that turns a broken invariant into a duplicate attempt number
 * nobody notices until the unique constraint fires somewhere else.
 *
 * Both scope predicates travel with every run, so this stays a workspace-
 * scoped read rather than a lookup by a globally unique id. The caller holds
 * the runs' row locks, so no concurrent claim can insert an attempt between
 * this read and the insert that follows it.
 */
export async function withNextAttemptNumbers<
  Run extends {
    readonly id: string;
    readonly org_id: string;
    readonly workspace_id: string;
  },
>(
  executor: DatabaseExecutor,
  runs: readonly Run[],
): Promise<ReadonlyArray<Run & { readonly attempt: number }>> {
  if (runs.length === 0) return [];

  const rows = await executor
    .selectFrom('simulation_executions')
    .select(['run_id', (eb) => eb.fn.max('attempt').as('attempt')])
    .where((eb) =>
      eb.or(
        runs.map((run) =>
          eb.and([
            eb('org_id', '=', run.org_id),
            eb('workspace_id', '=', run.workspace_id),
            eb('run_id', '=', run.id),
          ]),
        ),
      ),
    )
    .groupBy('run_id')
    .execute();

  const highest = new Map(rows.map((row) => [row.run_id, Number(row.attempt)]));
  return runs.map((run) => ({
    ...run,
    attempt: (highest.get(run.id) ?? 0) + 1,
  }));
}

export interface ExecutionInsert {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly runnerId: string;
  readonly egressAddress: string | null;
  readonly leaseExpiresAt: Date;
  readonly startedAt: Date;
}

/** One statement for N attempts. */
export function insertExecutions(
  executor: DatabaseExecutor,
  rows: readonly ExecutionInsert[],
) {
  return executor
    .insertInto('simulation_executions')
    .values(
      rows.map((row) => ({
        org_id: row.orgId,
        workspace_id: row.workspaceId,
        run_id: row.runId,
        attempt: row.attempt,
        runner_id: row.runnerId,
        egress_address: row.egressAddress,
        lease_expires_at: row.leaseExpiresAt,
        // Null until something is written. The prefix is deterministic, but
        // claiming it here would say a record exists where none does yet; the
        // report sets it alongside the artifact rows it is describing.
        record_prefix: null,
        started_at: row.startedAt,
        created_at: row.startedAt,
        updated_at: row.startedAt,
      })),
    )
    .returning(['id', 'run_id', 'attempt'])
    .execute();
}

/**
 * An execution by its own id, with the run's scope and lease state.
 *
 * **A bounded exception to the scope-predicate rule**, and the reason it is
 * bounded: the runner is never handed an organization or a workspace, so it
 * has no tenant selector to filter by and could not supply one honestly. The
 * execution id is a server-minted uuid the runner only holds because this
 * service gave it out, and the caller re-derives the tenant from the row
 * rather than trusting anything the runner said. Every write that follows is
 * scoped by both predicates taken from here. This must not become a general
 * selector-based access path.
 *
 * The execution and its run are locked together, because every caller decides
 * something about both: whether this attempt may still report, and what its
 * ending means for the run. Taking them in one statement is also what removes
 * the lock-ordering question between a report and the sweep -- whichever
 * arrives second finds the row already closed and says so.
 *
 * Locked for an update that changes no key, never `for update`: every
 * caller changes only an attempt's lease, stage and ending. `for update`
 * also waits on the lock a foreign key check takes, and a usage report takes
 * exactly that on the execution when it inserts its row, before it updates
 * the execution's answer time. A heartbeat then waits on the report while
 * the report's update waits on the heartbeat, a deadlock PostgreSQL breaks
 * by cancelling one of them -- the shape of the heartbeat it cancelled on 19
 * Nov 2026. This lock does not wait on a foreign key
 * check, so the report's update simply waits for the heartbeat to commit.
 */
export function lockExecutionById(
  executor: DatabaseExecutor,
  executionId: string,
) {
  return executor
    .selectFrom('simulation_executions')
    .innerJoin('simulation_runs', (join) =>
      join
        .onRef('simulation_runs.org_id', '=', 'simulation_executions.org_id')
        .onRef(
          'simulation_runs.workspace_id',
          '=',
          'simulation_executions.workspace_id',
        )
        .onRef('simulation_runs.id', '=', 'simulation_executions.run_id'),
    )
    .innerJoin(
      'organizations',
      'organizations.id',
      'simulation_executions.org_id',
    )
    .select([
      'simulation_executions.id as id',
      'simulation_executions.org_id as org_id',
      'simulation_executions.workspace_id as workspace_id',
      'simulation_executions.run_id as run_id',
      'simulation_executions.attempt as attempt',
      'simulation_executions.runner_id as runner_id',
      'simulation_executions.lease_expires_at as lease_expires_at',
      'simulation_executions.ended_at as ended_at',
      'simulation_executions.ending as ending',
      'simulation_executions.ending_cause as ending_cause',
      'simulation_executions.closed_by as closed_by',
      'simulation_executions.agent_reported_version as agent_reported_version',
      'simulation_executions.cpus as cpus',
      'simulation_executions.memory_bytes as memory_bytes',
      'simulation_executions.provider_refused_at as provider_refused_at',
      'simulation_executions.provider_refusal as provider_refusal',
      'simulation_executions.provider_answered_at as provider_answered_at',
      'simulation_executions.persona_failed_at as persona_failed_at',
      'simulation_executions.started_at as started_at',
      'simulation_runs.state as run_state',
      'simulation_runs.ending as run_ending',
      'simulation_runs.current_execution_id as current_execution_id',
      'simulation_runs.run_kind as run_kind',
      'simulation_runs.gate_run as gate_run',
      'organizations.status as org_status',
    ])
    .where('simulation_executions.id', '=', executionId)
    .forNoKeyUpdate(['simulation_executions', 'simulation_runs'])
    .executeTakeFirst();
}

export async function extendLease(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly leaseExpiresAt: Date;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_executions')
    .set({ lease_expires_at: input.leaseExpiresAt, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

export interface ExecutionClose {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly executionId: string;
  readonly ending: SimulationRunEnding;
  readonly cause: string;
  readonly endedAt: Date;
  readonly repositoryCommit: string | null;
  readonly agentReportedVersion: string | null;
  /** Where the record went. Null when the attempt never reported one. */
  readonly recordPrefix: string | null;
  /** Each part of the record, with its state. */
  readonly recordParts: StoredParts;
  /** What the attempt's host had; null when no report arrived. */
  readonly cpus: number | null;
  readonly memoryBytes: bigint | null;
  /**
   * Which of the two writers ended this attempt. Recorded rather than
   * inferred: both leave an execution with `ended_at` set, and a report that
   * arrives afterwards is a replay from one and a first delivery the run no
   * longer wants from the other.
   */
  readonly closedBy: SimulationExecutionCloser;
  readonly now: Date;
}

/**
 * The complete set of fields an ending writes, against an execution that has
 * not already ended. A second delivery of the same report updates nothing and
 * is answered as a replay rather than producing a second ending.
 */
export async function closeExecution(
  executor: DatabaseExecutor,
  input: ExecutionClose,
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_executions')
    .set({
      ending: input.ending,
      ending_cause: input.cause,
      ended_at: input.endedAt,
      repository_commit: input.repositoryCommit,
      agent_reported_version: input.agentReportedVersion,
      record_prefix: input.recordPrefix,
      record_parts: JSON.stringify(input.recordParts),
      cpus: input.cpus,
      memory_bytes: input.memoryBytes,
      ...(input.closedBy === 'lease_sweep'
        ? {
            // No artifact report exists for a swept attempt.
            recording_summary: sql`coalesce(recording_summary, '{"status":"not_applicable"}'::jsonb)`,
          }
        : {}),
      closed_by: input.closedBy,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

export async function countStaleSignInAttempts(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
  },
): Promise<number> {
  const { attempts } = await executor
    .selectFrom('simulation_executions')
    .select((eb) => eb.fn.countAll<string>().as('attempts'))
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('ending', '=', 'could_not_start')
    .where('ending_cause', '=', SAVED_SIGN_IN_STALE)
    .executeTakeFirstOrThrow();
  return Number(attempts);
}

/**
 * Attempts of this run that ended `interrupted` with a standing provider
 * capacity refusal (`rate_limit` or `overload`) from before they ended.
 * Disjoint from `countStaleSignInAttempts` (`ending = 'could_not_start'`).
 */
export async function countCapacityRefusalAttempts(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
  },
): Promise<number> {
  const { attempts } = await executor
    .selectFrom('simulation_executions')
    .select((eb) => eb.fn.countAll<string>().as('attempts'))
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('ending', '=', 'interrupted')
    .where('ended_at', 'is not', null)
    .where('provider_refused_at', 'is not', null)
    .where(sql<boolean>`provider_refused_at <= ended_at`)
    .where(
      sql<boolean>`(provider_answered_at is null or provider_refused_at > provider_answered_at)`,
    )
    .where(
      sql<boolean>`provider_refusal->>'reason' in ('rate_limit', 'overload')`,
    )
    .executeTakeFirstOrThrow();
  return Number(attempts);
}

/**
 * Stores a refusal the AI model provider gave this attempt's calls, when it
 * is the latest: a later refusal replaces an earlier one, and an earlier one
 * arriving late changes nothing. One no later than the attempt's latest
 * completed answer is one the agent already got past, and is not kept. On a
 * closed attempt, only a refusal from before it ended is kept; one after had
 * no part in how it ended.
 */
export async function recordProviderRefusal(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly at: Date;
    /** The refusal's provider, status and reason, as JSON. */
    readonly refusal: string;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_executions')
    .set({
      provider_refused_at: input.at,
      provider_refusal: input.refusal,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where((eb) =>
      eb.and([
        eb.or([
          eb('provider_refused_at', 'is', null),
          eb('provider_refused_at', '<', input.at),
        ]),
        eb.or([
          eb('provider_answered_at', 'is', null),
          eb('provider_answered_at', '<', input.at),
        ]),
        eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', input.at)]),
      ]),
    )
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

/**
 * An answer the provider completed, by when it began: the attempt keeps the
 * latest. A refusal stands only while it is later than this, so a completed
 * answer clears an earlier refusal whichever of the two arrives first, and a
 * delayed report of an earlier answer moves nothing back. Only while the
 * attempt is running: a closed attempt's ending was already decided.
 */
export async function recordCompletedAnswer(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly answeredAt: Date;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_executions')
    .set({ provider_answered_at: input.answeredAt, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where('ended_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('provider_answered_at', 'is', null),
        eb('provider_answered_at', '<', input.answeredAt),
      ]),
    )
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

/**
 * A closed attempt's ending, replaced because the provider refused its calls
 * before it ended. Names the ending it expects, so an attempt somebody else
 * already changed is left alone.
 */
export async function replaceExecutionEnding(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly expectedEnding: SimulationRunEnding;
    readonly ending: SimulationRunEnding;
    readonly cause: string;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_executions')
    .set({
      ending: input.ending,
      ending_cause: input.cause,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where('ending', '=', input.expectedEnding)
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

/**
 * A stage the runner says it entered, at the time the runner's own clock says
 * it happened. `created_at` is ours, and the two are never presented as
 * interchangeable.
 *
 * A stage already recorded is left exactly as it was. The heartbeat repeats
 * the current stage every twenty seconds and the final report carries the
 * whole list again, so the first arrival -- the earliest we could have known
 * -- is the one kept.
 */
export async function recordStage(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly stage: SimulationStage;
    readonly enteredAt: Date;
  },
): Promise<void> {
  await executor
    .insertInto('simulation_stages')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      run_id: input.runId,
      execution_id: input.executionId,
      stage: input.stage,
      entered_at: input.enteredAt,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'execution_id', 'stage'])
        .doNothing(),
    )
    .execute();
}

/**
 * One row per stored file. A row exists because a file does: nothing is
 * reserved, nothing is counted, and nothing gates a launch.
 *
 * A re-sent report carries the same keys, so a conflict on the execution's own
 * storage key is left alone rather than duplicated.
 */
/**
 * PostgreSQL's extended query protocol carries the parameter count in an
 * int16, so one statement binds at most 65,535 of them. This insert uses
 * eight per row, which makes 8,192 rows the first size that fails -- below
 * the ten thousand session files a single Claude Code run can produce, and
 * far below the "no ceiling" the evidence document requires. Chunking is what
 * lets the ceiling come off the wire instead of being moved here.
 *
 * All chunks run inside the caller's transaction, sequentially: a Kysely
 * transaction is one connection, so concurrent statements through it are a
 * correctness bug rather than an optimisation.
 */
const ARTIFACT_PARAMETERS_PER_ROW = 8;
const ARTIFACTS_PER_STATEMENT = Math.floor(
  65_535 / ARTIFACT_PARAMETERS_PER_ROW,
);

export async function recordArtifacts(
  executor: DatabaseExecutor,
  rows: ReadonlyArray<{
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly kind: SimulationArtifactKind;
    readonly storageKey: string;
    readonly byteCount: bigint;
    readonly sha256: string;
  }>,
): Promise<void> {
  if (rows.length === 0) return;

  for (
    let offset = 0;
    offset < rows.length;
    offset += ARTIFACTS_PER_STATEMENT
  ) {
    // One transaction is one connection, so these are sequential by necessity.
    // eslint-disable-next-line no-await-in-loop
    await insertArtifactChunk(
      executor,
      rows.slice(offset, offset + ARTIFACTS_PER_STATEMENT),
    );
  }
}

async function insertArtifactChunk(
  executor: DatabaseExecutor,
  rows: ReadonlyArray<{
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly kind: SimulationArtifactKind;
    readonly storageKey: string;
    readonly byteCount: bigint;
    readonly sha256: string;
  }>,
): Promise<void> {
  await executor
    .insertInto('simulation_artifacts')
    .values(
      rows.map((row) => ({
        org_id: row.orgId,
        workspace_id: row.workspaceId,
        run_id: row.runId,
        execution_id: row.executionId,
        kind: row.kind,
        storage_key: row.storageKey,
        byte_count: row.byteCount,
        sha256: row.sha256,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'execution_id', 'storage_key'])
        .doNothing(),
    )
    .execute();
}

/**
 * Attempts whose holder stopped reporting. Served by the partial index on
 * `lease_expires_at where ended_at is null`, so this reads only live leases.
 */
export function findExpiredExecutions(
  executor: DatabaseExecutor,
  input: { readonly now: Date; readonly limit: number },
) {
  return executor
    .selectFrom('simulation_executions')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'run_id',
      'attempt',
      'lease_expires_at',
    ])
    .where('ended_at', 'is', null)
    .where('lease_expires_at', '<', input.now)
    .orderBy('lease_expires_at')
    .limit(input.limit)
    .execute();
}

/**
 * One execution and everything it recorded, for reading back. No lock: a
 * reader decides nothing, and both scope predicates travel with it.
 */
export function findExecutionForReading(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
  },
) {
  return executor
    .selectFrom('simulation_executions')
    .select([
      'id',
      'attempt',
      'runner_id',
      'ending',
      'ending_cause',
      'agent_reported_version',
      'repository_commit',
      'record_prefix',
      'record_parts',
      'recording_summary',
      'closed_by',
      'started_at',
      'ended_at',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .executeTakeFirst();
}

/** Walks the workspace's scoped run/attempt index in key order. */
export function listPendingRecordingSummaries(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly after?:
      { readonly runId: string; readonly attempt: number } | undefined;
    readonly limit: number;
  },
) {
  const { orgId, workspaceId, after } = input;
  const pending = executor
    .selectFrom('simulation_executions')
    .select(['id as executionId', 'run_id as runId', 'attempt'])
    .where('org_id', '=', orgId)
    .where('workspace_id', '=', workspaceId)
    .where('ended_at', 'is not', null)
    .where('recording_summary', 'is', null)
    .orderBy('run_id')
    .orderBy('attempt')
    .limit(input.limit);
  return (
    after === undefined
      ? pending
      : pending.where(
          sql<boolean>`(run_id, attempt) > (${after.runId}::uuid, ${after.attempt}::integer)`,
        )
  ).execute();
}

export async function writeRecordingSummary(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly summary: StoredRecordingSummary;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('simulation_executions')
    .set({ recording_summary: JSON.stringify(input.summary) })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('id', '=', input.executionId)
    .where('recording_summary', 'is', null)
    .executeTakeFirst();
  return result.numUpdatedRows > 0n;
}

/** Every stage an execution entered, in the order it entered them. */
export function findStagesForReading(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionId: string;
  },
) {
  return executor
    .selectFrom('simulation_stages')
    .select(['stage', 'entered_at'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', '=', input.executionId)
    .orderBy('entered_at')
    .execute();
}

/** Every file stored for an execution: what exists, how big, and its digest. */
export function findArtifactsForReading(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionId: string;
  },
) {
  return executor
    .selectFrom('simulation_artifacts')
    .select(['kind', 'storage_key', 'byte_count', 'sha256'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', '=', input.executionId)
    .orderBy('storage_key')
    .execute();
}

/**
 * One attempt of a run by its number, as `findExecutionForReading` reads the
 * current one: a reader asking for an earlier attempt's record.
 */
export function findExecutionByAttempt(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly attempt: number;
  },
) {
  return executor
    .selectFrom('simulation_executions')
    .select([
      'id',
      'attempt',
      'runner_id',
      'ending',
      'ending_cause',
      'agent_reported_version',
      'repository_commit',
      'record_prefix',
      'record_parts',
      'recording_summary',
      'closed_by',
      'started_at',
      'ended_at',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('attempt', '=', input.attempt)
    .executeTakeFirst();
}

/** Every attempt of a run, oldest first. A retry never replaces the first. */
export function listExecutionsForRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
  },
) {
  return executor
    .selectFrom('simulation_executions')
    .select([
      'id',
      'attempt',
      'started_at',
      'ended_at',
      'ending',
      'ending_cause',
      'repository_commit',
      'record_parts',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .orderBy('attempt')
    .execute();
}

/** The stages of several attempts in one query, in the order entered. */
export function findStagesForExecutions(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionIds: readonly string[];
  },
) {
  return executor
    .selectFrom('simulation_stages')
    .select(['execution_id', 'stage', 'entered_at'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', 'in', input.executionIds)
    .orderBy('entered_at')
    .execute();
}

/**
 * What an ending needs about its run and this attempt: what decides which
 * parts of the record it could have, and the parts its two fingerprints are
 * hashed from. Read in
 * the ending's transaction, after the run's row is locked through its
 * execution.
 */
export function findRunForEnding(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
  },
) {
  return executor
    .selectFrom('simulation_runs')
    .innerJoin('simulation_executions', (join) =>
      join
        .onRef('simulation_executions.org_id', '=', 'simulation_runs.org_id')
        .onRef(
          'simulation_executions.workspace_id',
          '=',
          'simulation_runs.workspace_id',
        )
        .onRef('simulation_executions.run_id', '=', 'simulation_runs.id')
        .on('simulation_executions.id', '=', input.executionId),
    )
    .leftJoin('workflow_versions', (join) =>
      join
        .onRef('workflow_versions.org_id', '=', 'simulation_runs.org_id')
        .onRef(
          'workflow_versions.workspace_id',
          '=',
          'simulation_runs.workspace_id',
        )
        .onRef(
          'workflow_versions.id',
          '=',
          'simulation_runs.workflow_version_id',
        ),
    )
    .select([
      'simulation_runs.agent_name',
      'simulation_runs.agent_image_digest',
      'simulation_runs.model',
      'simulation_runs.mcp_setting',
      'simulation_runs.key_placement',
      'simulation_runs.repository_url',
      'simulation_runs.repository_commit',
      'simulation_runs.prepared_image_digest',
      'workflow_versions.content',
      'workflow_versions.product_start',
      runBrowserSetup.as('browser_setup'),
      'simulation_executions.started_signed_in',
    ])
    .where('simulation_runs.org_id', '=', input.orgId)
    .where('simulation_runs.workspace_id', '=', input.workspaceId)
    .where('simulation_runs.id', '=', input.runId)
    .executeTakeFirstOrThrow();
}

/**
 * Marks the claim's runs that start signed in, by each attempt's
 * own id. Written once their assignments are built, after the claim
 * commits: whether a login has a saved state is read then.
 */
export async function markStartedSignedIn(
  executor: DatabaseExecutor,
  attempts: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionId: string;
  }[],
): Promise<void> {
  if (attempts.length === 0) return;
  const tuples = sql.join(
    attempts.map(
      (one) =>
        sql`(${one.orgId}::uuid, ${one.workspaceId}::uuid, ${one.executionId}::uuid)`,
    ),
  );
  await executor
    .updateTable('simulation_executions')
    .set({ started_signed_in: true })
    .where(sql<boolean>`(org_id, workspace_id, id) in (${tuples})`)
    .execute();
}

/**
 * What a stale-sign-in ending needs to find the login the run was given,
 * read before the ending's transaction: the attempt's scope and start,
 * whether it was handed a sign-in, and the run's product, vault version,
 * workflow content and key placement.
 */
export function findRunForStaleSignIn(
  executor: DatabaseExecutor,
  executionId: string,
) {
  return executor
    .selectFrom('simulation_executions')
    .innerJoin('simulation_runs', (join) =>
      join
        .onRef('simulation_runs.org_id', '=', 'simulation_executions.org_id')
        .onRef(
          'simulation_runs.workspace_id',
          '=',
          'simulation_executions.workspace_id',
        )
        .onRef('simulation_runs.id', '=', 'simulation_executions.run_id'),
    )
    .leftJoin('workflow_versions', (join) =>
      join
        .onRef('workflow_versions.org_id', '=', 'simulation_runs.org_id')
        .onRef(
          'workflow_versions.workspace_id',
          '=',
          'simulation_runs.workspace_id',
        )
        .onRef(
          'workflow_versions.id',
          '=',
          'simulation_runs.workflow_version_id',
        ),
    )
    .select([
      'simulation_executions.org_id',
      'simulation_executions.workspace_id',
      'simulation_executions.started_signed_in',
      'simulation_runs.id as run_id',
      'simulation_runs.product_key',
      'simulation_runs.brand_vault_version_id',
      'simulation_runs.key_placement',
      'workflow_versions.content',
    ])
    .where('simulation_executions.id', '=', executionId)
    .executeTakeFirst();
}

/** The models that served an attempt, in the order the API took the usage. */
export function findServedModels(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionId: string;
  },
) {
  return executor
    .selectFrom('simulation_execution_usage')
    .select(['model', 'output_tokens'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', '=', input.executionId)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

/** How many simulated-user files the API stored for an attempt. */
export async function countSimulatedUserFiles(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly executionId: string;
  },
): Promise<number> {
  const row = await executor
    .selectFrom('simulation_artifacts')
    .select((eb) => eb.fn.countAll<string>().as('files'))
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('execution_id', '=', input.executionId)
    .where('kind', '=', 'simulated_user')
    .executeTakeFirstOrThrow();
  return Number(row.files);
}
