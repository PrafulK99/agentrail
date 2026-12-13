import type {
  BrandAttemptKind,
  BrandAttemptResult,
  Database,
  DatabaseExecutor,
  Json,
  Selectable,
  SimulationSurface,
} from '@agentrail/db';
import { sql } from '@agentrail/db';

/**
 * Brand discovery's attempt rows: workspace data, so every query filters on
 * the resolved `org_id` and `workspace_id`. The sandbox's routes take both
 * from the verified attempt token, never from the request.
 */

export type AttemptRow = Selectable<Database['brand_attempts']>;

export interface AttemptScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** Serializes `open` per workspace: the overdue pass, the `held` check and the insert. */
export async function lockAttemptsOfWorkspace(
  tx: DatabaseExecutor,
  scope: AttemptScope,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`brand-attempts:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    tx,
  );
}

/**
 * Whether an attempt drives the workspace's signed-in browser: getting in,
 * making a key, and anything on the web app. Derived from the kind and the
 * surface (parent's ruling 2026-11-20, from interface decisions section B:
 * "Browser attempts run one after another, attempts with a key side by
 * side"), so the row needs no column for it. A job attempt on a CLI joins
 * them: it may be handed the line's login and read the workspace inbox, so
 * two must not read each other's codes (parent's ruling, 2026-11-21).
 */
export function usesBrowserSession(attempt: {
  readonly kind: BrandAttemptKind;
  readonly surface: SimulationSurface | null;
}): boolean {
  return (
    attempt.kind === 'getting_in' ||
    attempt.kind === 'keys' ||
    // Every explore is given the mail tool, and an MCP explore may be handed
    // our login: the lane is the attempts that read mail or are handed a
    // login (parent's ruling, 2026-11-21).
    attempt.kind === 'explore' ||
    // What is left is a job: on the web app, or on a CLI it may log in
    // with our login and the mail tool.
    attempt.surface === 'web_app' ||
    attempt.surface === 'cli'
  );
}

/** The overdue rule's inputs. */
export interface OverdueRule {
  /** Per kind with an entry: rows started before this are overdue. */
  readonly startedBefore: readonly {
    readonly kind: BrandAttemptKind;
    readonly at: Date;
  }[];
  readonly cause: string;
  readonly now: Date;
}

/**
 * The overdue rule, as one update: an unended attempt that started (it has a
 * record prefix) and whose deadline has passed -- its re-stamped start, its
 * kind's budget and two margins -- ends with `cause`. An attempt only waiting
 * on Vercel has no prefix and is never ended by it.
 * The caller adds the scope.
 */
function endOverdue(tx: DatabaseExecutor, rule: OverdueRule) {
  return tx
    .updateTable('brand_attempts')
    .set({ ended_at: rule.now, failure_cause: rule.cause })
    .where('ended_at', 'is', null)
    .where('record_prefix', 'is not', null)
    .where((eb) =>
      eb.or(
        rule.startedBefore.map(({ kind, at }) =>
          eb.and([eb('kind', '=', kind), eb('started_at', '<', at)]),
        ),
      ),
    );
}

/**
 * Ends every overdue attempt of the workspace (`endOverdue`'s rule), inside
 * `open`. Answers the ids it ended.
 */
export async function endOverdueAttempts(
  tx: DatabaseExecutor,
  scope: AttemptScope,
  rule: OverdueRule,
): Promise<readonly string[]> {
  if (rule.startedBefore.length === 0) return [];
  const ended = await endOverdue(tx, rule)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .returning('id')
    .execute();
  return ended.map(({ id }) => id);
}

/** An attempt the sweep ended, with the workspace it belongs to. */
export interface OverdueAttempt extends AttemptScope {
  readonly attemptId: string;
}

/**
 * Ends every workspace's overdue attempts by `endOverdue`'s rule alone, for
 * the sweep: a workspace that opens no new attempt would otherwise keep a
 * dead one running. The sweep holds no tenant, as the simulation lease sweep
 * holds none (agentrail/packages/db/AGENTS.md); each row answers its own predicates,
 * and every write after takes them from it.
 */
export async function endOverdueAttemptsOfEveryWorkspace(
  tx: DatabaseExecutor,
  rule: OverdueRule,
): Promise<readonly OverdueAttempt[]> {
  if (rule.startedBefore.length === 0) return [];
  const ended = await endOverdue(tx, rule)
    .returning(['id', 'org_id', 'workspace_id'])
    .execute();
  return ended.map((row) => ({
    attemptId: row.id,
    orgId: row.org_id,
    workspaceId: row.workspace_id,
  }));
}

/**
 * An unended attempt the new one must wait for: one of the same kind, line,
 * job and surface; or, for an attempt that drives the signed-in browser, any
 * unended attempt that does.
 */
export async function findHoldingAttempt(
  tx: DatabaseExecutor,
  scope: AttemptScope,
  attempt: {
    readonly kind: BrandAttemptKind;
    readonly productKey: string | null;
    readonly capabilityKey: string | null;
    readonly surface: SimulationSurface | null;
  },
): Promise<string | undefined> {
  const browser = usesBrowserSession(attempt);
  const holder = await tx
    .selectFrom('brand_attempts')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('ended_at', 'is', null)
    .where((eb) => {
      const same = eb.and([
        eb('kind', '=', attempt.kind),
        eb('product_key', 'is not distinct from', attempt.productKey),
        eb('capability_key', 'is not distinct from', attempt.capabilityKey),
        eb('surface', 'is not distinct from', attempt.surface),
      ]);
      // The rows `usesBrowserSession` puts in the lane, in SQL.
      return browser
        ? eb.or([
            same,
            eb('kind', 'in', ['getting_in', 'keys', 'explore']),
            eb('surface', 'in', ['web_app', 'cli']),
          ])
        : same;
    })
    .orderBy('started_at')
    .limit(1)
    .executeTakeFirst();
  return holder?.id;
}

export async function insertAttempt(
  tx: DatabaseExecutor,
  scope: AttemptScope,
  attempt: {
    readonly kind: BrandAttemptKind;
    readonly productKey: string | null;
    readonly capabilityKey: string | null;
    readonly surface: SimulationSurface | null;
    readonly model: string;
    /**
     * The Inngest run that opened it, its owner until the attempt's own run
     * claims it; null when no run opened it (the operators' command).
     */
    readonly inngestRunId: string | null;
    readonly now: Date;
  },
): Promise<string> {
  const { id } = await tx
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: attempt.kind,
      product_key: attempt.productKey,
      capability_key: attempt.capabilityKey,
      surface: attempt.surface,
      started_at: attempt.now,
      model: attempt.model,
      inngest_run_id: attempt.inngestRunId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

export async function findAttempt(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  attemptId: string,
): Promise<AttemptRow | undefined> {
  return executor
    .selectFrom('brand_attempts')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', attemptId)
    .executeTakeFirst();
}

/**
 * The workspace's attempts among `attemptIds`, in one read, in no set order:
 * only the columns the inside documents read.
 */
export async function findAttempts(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  attemptIds: readonly string[],
): Promise<
  Pick<AttemptRow, 'id' | 'kind' | 'surface' | 'result' | 'report'>[]
> {
  if (attemptIds.length === 0) return [];
  return executor
    .selectFrom('brand_attempts')
    .select(['id', 'kind', 'surface', 'result', 'report'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', attemptIds)
    .execute();
}

/**
 * The attempt's own Inngest run takes the row over from the run that opened
 * it, while the attempt is unended. Answers whether it did.
 */
export async function claimAttemptRun(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  input: {
    readonly attemptId: string;
    readonly inngestRunId: string;
    readonly now: Date;
  },
): Promise<boolean> {
  const claimed = await executor
    .updateTable('brand_attempts')
    // The gone-runs sweep measures its grace from `started_at`, so a claim
    // stamps it again: the new owner is never asked about seconds after it
    // took the row. Only before the sandbox started: once it has, the
    // overdue rule measures from the start `markAttemptStarted` stamped.
    .set((eb) => ({
      inngest_run_id: input.inngestRunId,
      started_at: eb
        .case()
        .when('record_prefix', 'is', null)
        .then(input.now)
        .else(eb.ref('started_at'))
        .end(),
    }))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return claimed.numUpdatedRows > 0n;
}

/** An unended row and the Inngest run that owns it, for the gone-runs sweep. */
export interface OwnedRow {
  readonly id: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly inngestRunId: string;
}

/**
 * Every workspace's unended attempts with an owning run that started before
 * `startedBefore`, for the gone-runs sweep. Rows made before the run id was
 * stored have none and are left alone. The sweep holds no tenant, as the
 * overdue sweep holds none; every write after takes both predicates from
 * the row.
 */
export async function findOwnedUnendedAttempts(
  executor: DatabaseExecutor,
  startedBefore: Date,
): Promise<readonly OwnedRow[]> {
  const rows = await executor
    .selectFrom('brand_attempts')
    .select(['id', 'org_id', 'workspace_id', 'inngest_run_id'])
    .where('ended_at', 'is', null)
    .where('inngest_run_id', 'is not', null)
    .where('started_at', '<', startedBefore)
    .execute();
  return rows.flatMap((row) =>
    row.inngest_run_id === null
      ? []
      : [
          {
            id: row.id,
            orgId: row.org_id,
            workspaceId: row.workspace_id,
            inngestRunId: row.inngest_run_id,
          },
        ],
  );
}

/**
 * The sandbox has started: `started_at` is stamped again, to now, and the
 * record's folder is set, which is what marks an attempt as started. Only
 * an attempt not ended and not yet started.
 */
export async function markAttemptStarted(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  input: {
    readonly attemptId: string;
    readonly recordPrefix: string;
    readonly now: Date;
  },
): Promise<boolean> {
  const started = await executor
    .updateTable('brand_attempts')
    .set({ started_at: input.now, record_prefix: input.recordPrefix })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('ended_at', 'is', null)
    .where('record_prefix', 'is', null)
    .executeTakeFirst();
  return started.numUpdatedRows > 0n;
}

/** How an attempt ends: the agent's result, or our failure cause, never both. */
export type AttemptEnding =
  | {
      readonly kind: 'result';
      readonly result: BrandAttemptResult;
      readonly stoppedBy: string | null;
      readonly report: Json;
      readonly recordParts: Json;
    }
  | {
      readonly kind: 'failure';
      readonly cause: string;
      readonly report: Json | null;
      readonly recordParts: Json | null;
    };

/**
 * Ends the attempt unless it has ended already: a report and an overdue
 * check that race leave exactly one ending, whichever committed first.
 * Answers whether this call ended it.
 */
export async function endAttempt(
  executor: DatabaseExecutor,
  scope: AttemptScope,
  attemptId: string,
  ending: AttemptEnding,
  now: Date,
): Promise<boolean> {
  const ended = await executor
    .updateTable('brand_attempts')
    .set(
      ending.kind === 'result'
        ? {
            ended_at: now,
            result: ending.result,
            stopped_by: ending.stoppedBy,
            report: ending.report,
            record_parts: ending.recordParts,
          }
        : {
            ended_at: now,
            failure_cause: ending.cause,
            report: ending.report,
            record_parts: ending.recordParts,
          },
    )
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', attemptId)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return ended.numUpdatedRows > 0n;
}

/**
 * The gone-runs sweep's ending, in one write across workspaces: each row
 * ends as a failure with `cause` only while its own unended row is still
 * owned by the run the sweep read, matched by its own org, workspace and id.
 * Answers the ids it ended.
 */
export async function endGoneAttempts(
  executor: DatabaseExecutor,
  rows: readonly OwnedRow[],
  cause: string,
  now: Date,
): Promise<string[]> {
  if (rows.length === 0) return [];
  const ended = await executor
    .updateTable('brand_attempts')
    .set({
      ended_at: now,
      failure_cause: cause,
      report: null,
      record_parts: null,
    })
    // Four array parameters however many rows: one bind per row field
    // would pass PostgreSQL's 65,535-parameter limit on a large backlog.
    .where(
      sql<boolean>`(org_id, workspace_id, id, inngest_run_id) in (select * from unnest(${rows.map((row) => row.orgId)}::uuid[], ${rows.map((row) => row.workspaceId)}::uuid[], ${rows.map((row) => row.id)}::uuid[], ${rows.map((row) => row.inngestRunId)}::text[]))`,
    )
    .where('ended_at', 'is', null)
    .returning('id')
    .execute();
  return ended.map(({ id }) => id);
}
