import { sql, type DatabaseExecutor } from '@agentrail/db';
import type { PluginEnvironment } from '@agentrail/contracts';
import type { TrackingScope } from './tracking-repository.js';
import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
export interface AttemptFilter {
  environment?: PluginEnvironment;
  from?: Date;
  to?: Date;
  journeyId?: string;
  journeyEventIds?: readonly string[];
  workflowId?: string;
  trackingVersionId?: string;
  pluginId?: string;
}

function attempts(
  db: DatabaseExecutor,
  scope: TrackingScope,
  filter: AttemptFilter,
) {
  let q = db
    .selectFrom('workflow_attempts as a')
    .where('a.org_id', '=', scope.orgId)
    .where('a.workspace_id', '=', scope.workspaceId);
  if (filter.environment) q = q.where('a.environment', '=', filter.environment);
  if (filter.from) q = q.where('a.started_at', '>=', filter.from);
  if (filter.to) q = q.where('a.started_at', '<', filter.to);
  if (filter.journeyEventIds !== undefined) {
    const eventIds = [...filter.journeyEventIds];
    if (eventIds.length === 0) {
      q = q.where(sql<boolean>`false`);
    } else {
      q = q.where((eb) =>
        eb.exists(
          eb
            .selectFrom('workflow_attempt_facts as af')
            .select('af.attempt_id')
            .where('af.org_id', '=', scope.orgId)
            .where('af.workspace_id', '=', scope.workspaceId)
            .whereRef('af.attempt_id', '=', 'a.id')
            .where('af.event_id', '=', sql<string>`any(${eventIds}::text[])`),
        ),
      );
    }
  } else if (filter.journeyId) {
    const journeyId = filter.journeyId;
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom('workflow_attempt_facts as af')
          .innerJoin('linked_journey_members as m', (j) =>
            j
              .onRef('m.org_id', '=', 'af.org_id')
              .onRef('m.workspace_id', '=', 'af.workspace_id')
              .onRef('m.event_id', '=', 'af.event_id'),
          )
          .select('af.attempt_id')
          .where('af.org_id', '=', scope.orgId)
          .where('af.workspace_id', '=', scope.workspaceId)
          .whereRef('af.attempt_id', '=', 'a.id')
          .where('m.journey_id', '=', journeyId),
      ),
    );
  }
  if (filter.workflowId) q = q.where('a.workflow_id', '=', filter.workflowId);
  if (filter.trackingVersionId)
    q = q.where('a.tracking_version_id', '=', filter.trackingVersionId);
  if (filter.pluginId) {
    const pluginId = filter.pluginId;
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom('workflow_attempt_facts as af')
          .innerJoin('workflow_event_facts as f', (j) =>
            j
              .onRef('f.org_id', '=', 'af.org_id')
              .onRef('f.workspace_id', '=', 'af.workspace_id')
              .onRef('f.event_id', '=', 'af.event_id'),
          )
          .innerJoin('plugin_bindings as b', (j) =>
            j
              .onRef('b.org_id', '=', 'f.org_id')
              .onRef('b.workspace_id', '=', 'f.workspace_id')
              .onRef('b.id', '=', 'f.binding_id'),
          )
          .select('af.attempt_id')
          .where('af.org_id', '=', scope.orgId)
          .where('af.workspace_id', '=', scope.workspaceId)
          .whereRef('af.attempt_id', '=', 'a.id')
          .where('b.plugin_id', '=', pluginId),
      ),
    );
  }
  return q;
}
export function attemptPage(
  db: DatabaseExecutor,
  scope: TrackingScope,
  filter: AttemptFilter,
  cursor: TimestampIdCursor | undefined,
  limit: number,
) {
  let q = attempts(db, scope, filter);
  if (cursor)
    q = q.where(
      sql<boolean>`(a.started_at, a.id) > (${cursor.createdAt}, ${cursor.id}::uuid)`,
    );
  return q
    .innerJoin('workflows as w', (j) =>
      j
        .onRef('w.org_id', '=', 'a.org_id')
        .onRef('w.workspace_id', '=', 'a.workspace_id')
        .onRef('w.id', '=', 'a.workflow_id'),
    )
    .innerJoin('workflow_tracking_versions as v', (j) =>
      j
        .onRef('v.org_id', '=', 'a.org_id')
        .onRef('v.workspace_id', '=', 'a.workspace_id')
        .onRef('v.id', '=', 'a.tracking_version_id'),
    )
    .selectAll('a')
    .select(['w.title as workflow_title', 'v.version as tracking_version'])
    .orderBy('a.started_at')
    .orderBy('a.id')
    .limit(limit)
    .execute();
}
export function attempt(
  db: DatabaseExecutor,
  scope: TrackingScope,
  id: string,
) {
  return db
    .selectFrom('workflow_attempts as a')
    .innerJoin('workflows as w', (j) =>
      j
        .onRef('w.org_id', '=', 'a.org_id')
        .onRef('w.workspace_id', '=', 'a.workspace_id')
        .onRef('w.id', '=', 'a.workflow_id'),
    )
    .innerJoin('workflow_tracking_versions as v', (j) =>
      j
        .onRef('v.org_id', '=', 'a.org_id')
        .onRef('v.workspace_id', '=', 'a.workspace_id')
        .onRef('v.id', '=', 'a.tracking_version_id')
        .onRef('v.workflow_id', '=', 'a.workflow_id'),
    )
    .selectAll('a')
    .select([
      'w.title as workflow_title',
      'v.version as tracking_version',
      'v.workflow_version_id',
      'v.observation_seconds',
      'v.correction_seconds',
      'v.rules',
      'v.effective_at',
    ])
    .where('a.org_id', '=', scope.orgId)
    .where('a.workspace_id', '=', scope.workspaceId)
    .where('a.id', '=', id)
    .executeTakeFirst();
}
export function totals(
  db: DatabaseExecutor,
  scope: TrackingScope,
  filter: AttemptFilter,
  asOf: Date,
) {
  return attempts(db, scope, filter)
    .select([
      sql<number>`count(*)::int`.as('starts'),
      sql<number>`count(*) filter (where a.observation_ends_at <= ${asOf})::int`.as(
        'mature',
      ),
      sql<number>`count(*) filter (where a.state = 'pending')::int`.as(
        'pending',
      ),
      sql<number>`count(*) filter (where a.observation_ends_at <= ${asOf} and a.completed_within_window)::int`.as(
        'completedWithinWindow',
      ),
      sql<number>`count(*) filter (where a.state = 'completed')::int`.as(
        'completedEventually',
      ),
      sql<number>`count(*) filter (where a.state = 'failed')::int`.as('failed'),
      sql<number>`count(*) filter (where a.state = 'unknown')::int`.as(
        'unknown',
      ),
    ])
    .executeTakeFirstOrThrow();
}
export function trackingVersion(
  db: DatabaseExecutor,
  scope: TrackingScope,
  workflowId: string,
  id?: string,
) {
  let q = db
    .selectFrom('workflow_tracking_versions')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', workflowId);
  if (id) q = q.where('id', '=', id);
  return q.orderBy('version', 'desc').limit(1).executeTakeFirst();
}
type CohortFilter = AttemptFilter & {
  environment: PluginEnvironment;
  from: Date;
  to: Date;
};
export type PerformanceCohort =
  | {
      kind: 'workflow';
      filter: CohortFilter;
      tracking: Awaited<ReturnType<typeof trackingVersion>>;
    }
  | { kind: 'plugin'; filter: CohortFilter & { pluginId: string } }
  | {
      kind: 'attempt';
      attempt: NonNullable<Awaited<ReturnType<typeof attempt>>>;
    };

function cohortWork(
  db: DatabaseExecutor,
  scope: TrackingScope,
  cohort: PerformanceCohort,
) {
  let q = db
    .selectFrom('plugin_projection_work as p')
    .where('p.org_id', '=', scope.orgId)
    .where('p.workspace_id', '=', scope.workspaceId);
  if (cohort.kind === 'attempt') {
    const a = cohort.attempt;
    return q
      .where('p.namespace_id', '=', a.namespace_id)
      .where('p.environment', '=', a.environment)
      .where('p.hash_key_id', '=', a.hash_key_id)
      .where('p.operation_hash', '=', a.operation_hash);
  }
  const filter = cohort.filter;
  q = q.where('p.environment', '=', filter.environment);
  if (cohort.kind === 'plugin') {
    return q.where((eb) =>
      eb.or([
        eb.exists(
          attempts(db, scope, cohort.filter).select('a.id')
            .where(sql<boolean>`a.namespace_id=p.namespace_id and a.environment=p.environment
              and a.hash_key_id=p.hash_key_id and a.operation_hash=p.operation_hash`),
        ),
        sql<boolean>`exists (select 1 from workflow_event_facts f join plugin_bindings b
      on b.org_id=f.org_id and b.workspace_id=f.workspace_id and b.id=f.binding_id
      where f.org_id=${scope.orgId}::uuid and f.workspace_id=${scope.workspaceId}::uuid
        and f.namespace_id=p.namespace_id and f.environment=p.environment
        and f.hash_key_id=p.hash_key_id and f.operation_hash=p.operation_hash
        and b.plugin_id=${cohort.filter.pluginId}::uuid
        and f.occurred_at>=${filter.from} and f.occurred_at<${filter.to})`,
      ]),
    );
  }
  const v = cohort.tracking;
  if (v === undefined) return q.where(sql<boolean>`false`);
  return q.where('p.namespace_id', '=', v.namespace_id).where(sql<boolean>`(
    exists (select 1 from workflow_attempts a where a.org_id=${scope.orgId}::uuid and a.workspace_id=${scope.workspaceId}::uuid
      and a.workflow_id=${v.workflow_id}::uuid and a.tracking_version_id=${v.id}::uuid
      and a.namespace_id=p.namespace_id and a.environment=p.environment
      and a.hash_key_id=p.hash_key_id and a.operation_hash=p.operation_hash
      and a.started_at>=${filter.from} and a.started_at<${filter.to})
    or (not exists (select 1 from workflow_attempts a where a.org_id=${scope.orgId}::uuid and a.workspace_id=${scope.workspaceId}::uuid
      and a.workflow_id=${v.workflow_id}::uuid and a.namespace_id=p.namespace_id and a.environment=p.environment
      and a.hash_key_id=p.hash_key_id and a.operation_hash=p.operation_hash)
      and exists (select 1 from workflow_event_facts f
        where f.org_id=${scope.orgId}::uuid and f.workspace_id=${scope.workspaceId}::uuid
          and f.namespace_id=p.namespace_id and f.environment=p.environment
          and f.hash_key_id=p.hash_key_id and f.operation_hash=p.operation_hash
          and f.role='start' and f.event_name=(${JSON.stringify(v.rules)}::jsonb->'start'->>'eventName')
          and f.occurred_at>=${filter.from} and f.occurred_at<${filter.to}
          and ${v.id}::uuid=(select chosen.id from workflow_tracking_versions chosen
            where chosen.org_id=${scope.orgId}::uuid and chosen.workspace_id=${scope.workspaceId}::uuid
              and chosen.workflow_id=${v.workflow_id}::uuid
              and chosen.effective_at<=least(f.occurred_at,f.received_at)
            order by chosen.version desc limit 1)))
  )`);
}
export async function freshness(
  db: DatabaseExecutor,
  scope: TrackingScope,
  asOf: Date,
  cohort: PerformanceCohort,
) {
  const pending = await cohortWork(db, scope, cohort)
    .select([
      sql<number>`count(*)::int`.as('pending'),
      sql<Date | null>`min(p.created_at)`.as('oldest'),
    ])
    .where('p.processed_run_id', 'is', null)
    .executeTakeFirstOrThrow();
  const selectedAttempts =
    cohort.kind === 'attempt'
      ? db
          .selectFrom('workflow_attempts as a')
          .where('a.org_id', '=', scope.orgId)
          .where('a.workspace_id', '=', scope.workspaceId)
          .where('a.id', '=', cohort.attempt.id)
      : attempts(db, scope, cohort.filter);
  const due = await selectedAttempts
    .select(sql<number>`count(*)::int`.as('overdue'))
    .where('a.next_evaluation_at', '<=', asOf)
    .executeTakeFirstOrThrow();
  // Many event work rows share one operation/run. Rank each disposition once,
  // before evaluating whether a later run supersedes a limited disposition.
  const dispositions = cohortWork(db, scope, cohort)
    .select([
      'p.org_id',
      'p.workspace_id',
      'p.namespace_id',
      'p.environment',
      'p.hash_key_id',
      'p.operation_hash',
      'p.processed_run_id',
    ])
    .where('p.processed_run_id', 'is not', null)
    .distinct()
    .as('p');
  const run = await db
    .selectFrom(dispositions)
    .innerJoin('plugin_performance_runs as r', (j) =>
      j
        .onRef('r.org_id', '=', 'p.org_id')
        .onRef('r.workspace_id', '=', 'p.workspace_id')
        .onRef('r.id', '=', 'p.processed_run_id'),
    )
    .select(['r.id', 'r.evaluation_as_of', 'r.state'])
    // Surface an unresolved limited operation even after another operation succeeds.
    .orderBy(
      sql<boolean>`r.state='limited' and not exists (
      select 1 from plugin_projection_work newer join plugin_performance_runs nr
        on nr.org_id=newer.org_id and nr.workspace_id=newer.workspace_id and nr.id=newer.processed_run_id
      where newer.org_id=${scope.orgId}::uuid and newer.workspace_id=${scope.workspaceId}::uuid
        and newer.namespace_id=p.namespace_id and newer.environment=p.environment
        and newer.hash_key_id=p.hash_key_id and newer.operation_hash=p.operation_hash and nr.revision>r.revision
    )`,
      'desc',
    )
    .orderBy('r.revision', 'desc')
    .limit(1)
    .executeTakeFirst();
  return { pending, due, run };
}
export async function unassignedInvocations(
  db: DatabaseExecutor,
  scope: TrackingScope,
  filter: AttemptFilter & {
    pluginId: string;
    environment: PluginEnvironment;
    from: Date;
    to: Date;
  },
) {
  const row = await db
    .selectFrom('workflow_event_facts as f')
    .innerJoin('plugin_bindings as b', (j) =>
      j
        .onRef('b.org_id', '=', 'f.org_id')
        .onRef('b.workspace_id', '=', 'f.workspace_id')
        .onRef('b.id', '=', 'f.binding_id'),
    )
    .select(
      sql<number>`count(distinct (f.binding_id, f.invocation_id))::int`.as(
        'count',
      ),
    )
    .where('f.org_id', '=', scope.orgId)
    .where('f.workspace_id', '=', scope.workspaceId)
    .where('b.plugin_id', '=', filter.pluginId)
    .where('f.environment', '=', filter.environment)
    .where('f.occurred_at', '>=', filter.from)
    .where('f.occurred_at', '<', filter.to)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('workflow_attempt_facts as af')
            .innerJoin('workflow_event_facts as assigned', (j) =>
              j
                .onRef('assigned.org_id', '=', 'af.org_id')
                .onRef('assigned.workspace_id', '=', 'af.workspace_id')
                .onRef('assigned.event_id', '=', 'af.event_id'),
            )
            .select('af.event_id')
            .where('af.org_id', '=', scope.orgId)
            .where('af.workspace_id', '=', scope.workspaceId)
            .whereRef('assigned.binding_id', '=', 'f.binding_id')
            .whereRef('assigned.invocation_id', '=', 'f.invocation_id'),
        ),
      ),
    )
    .executeTakeFirstOrThrow();
  return row.count;
}
export function journey(
  db: DatabaseExecutor,
  scope: TrackingScope,
  id: string,
) {
  return db
    .selectFrom('linked_journeys')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .executeTakeFirst();
}
