import {
  workflowTrackingRulesSchema,
  type WorkflowTrackingVersion,
  type WorkflowAttempt,
  type WorkflowPerformanceQuery,
  type PerformanceWindowQuery,
  type PaginationQuery,
  type WorkflowPerformance,
  type PluginPerformance,
  type WorkflowAttemptDetail,
  type PerformanceFreshness,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { ConfigurationError } from '../../errors/configuration-error.js';
import {
  recordNotFound,
  ValidationError,
  InvariantViolationError,
} from '../../errors/index.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
  decodeTimestampTextCursor,
  encodeTimestampTextCursor,
} from '../../domain/keyset-cursor.js';
import type { TrackingScope } from './tracking-repository.js';
import * as trackingRepository from './tracking-repository.js';
import * as pluginRepository from './plugin-registry-repository.js';
import * as repository from './performance-repository.js';
import {
  createClickHouseSettledJourneysReader,
  readWorkspaceRaw,
  settledReadCutoff,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import type { EvidenceRow } from '../../ports/raw-event-store.js';

function trackingView(
  v: NonNullable<Awaited<ReturnType<typeof repository.trackingVersion>>>,
): WorkflowTrackingVersion {
  return {
    id: v.id,
    version: v.version,
    workflowVersionId: v.workflow_version_id,
    namespaceId: v.namespace_id,
    observationSeconds: v.observation_seconds,
    correctionSeconds: v.correction_seconds,
    rules: workflowTrackingRulesSchema.parse(v.rules),
    effectiveAt: v.effective_at.toISOString(),
  };
}
function attemptView(
  a: Awaited<ReturnType<typeof repository.attemptPage>>[number],
): WorkflowAttempt {
  return {
    id: a.id,
    workflowId: a.workflow_id,
    workflowTitle: a.workflow_title,
    trackingVersionId: a.tracking_version_id,
    trackingVersion: a.tracking_version,
    environment: a.environment,
    state: a.state,
    diagnostic: a.diagnostic,
    startedAt: a.started_at.toISOString(),
    observationEndsAt: a.observation_ends_at.toISOString(),
    correctionEndsAt: a.correction_ends_at.toISOString(),
    completedAt: a.completed_at?.toISOString() ?? null,
    completedWithinWindow: a.completed_within_window,
    durationMs:
      a.completed_at === null
        ? null
        : a.completed_at.getTime() - a.started_at.getTime(),
    projectionRunId: a.projection_run_id,
  };
}
function freshnessView(
  f: Awaited<ReturnType<typeof repository.freshness>>,
): PerformanceFreshness {
  return {
    pendingEvents: f.pending.pending,
    overdueAttempts: f.due.overdue,
    oldestPendingAt: f.pending.oldest?.toISOString() ?? null,
    projectedAt: f.run?.evaluation_as_of.toISOString() ?? null,
    runId: f.run?.id ?? null,
    runState: f.run?.state ?? null,
    stale:
      f.pending.pending > 0 || f.due.overdue > 0 || f.run?.state === 'limited',
  };
}
function evidenceView(
  e: EvidenceRow,
): WorkflowAttemptDetail['evidence']['items'][number] {
  let plugin: WorkflowAttemptDetail['evidence']['items'][number]['plugin'] =
    null;
  if (e.binding_id !== null) {
    if (
      e.plugin_id === null ||
      e.plugin_name === null ||
      e.platform === null ||
      e.deployment_ref === null ||
      e.invocation_id === null
    )
      throw new InvariantViolationError(
        'Plugin evidence lost its configured binding.',
      );
    let release = null;
    if (e.release_id !== null) {
      if (e.release_label === null || e.artifact_sha256 === null)
        throw new InvariantViolationError(
          'Plugin evidence lost its configured release.',
        );
      release = {
        id: e.release_id,
        label: e.release_label,
        artifactSha256: e.artifact_sha256,
      };
    }
    plugin = {
      id: e.plugin_id,
      name: e.plugin_name,
      platform: e.platform,
      bindingId: e.binding_id,
      deploymentRef: e.deployment_ref,
      invocationId: e.invocation_id,
      release,
    };
  }
  let journey = null;
  if (e.journey_id !== null) {
    if (e.membership_state === null || e.journey_run_id === null)
      throw new InvariantViolationError(
        'Current journey membership lost its journey.',
      );
    journey = {
      id: e.journey_id,
      state: e.membership_state,
      runId: e.journey_run_id,
    };
  }
  return {
    eventId: e.event_id,
    eventName: e.event_name,
    sourceId: e.source_id,
    occurredAt: e.occurred_at.toISOString(),
    receivedAt: e.received_at.toISOString(),
    durationMs: e.duration_ms,
    included: e.included_attempt_id !== null,
    milestone: e.milestone_key,
    journey,
    plugin,
  };
}
function windowOf(query: PerformanceWindowQuery, asOf: Date) {
  const to = query.to === undefined ? asOf : new Date(query.to);
  const from =
    query.from === undefined
      ? new Date(to.getTime() - 30 * 86_400_000)
      : new Date(query.from);
  if (from >= to || to.getTime() - from.getTime() > 366 * 86_400_000)
    throw new ValidationError(
      'Choose an increasing window of at most 366 days.',
    );
  return { from, to };
}
async function page(
  db: DatabaseExecutor,
  scope: TrackingScope,
  filter: repository.AttemptFilter,
  query: PaginationQuery,
) {
  const rows = await repository.attemptPage(
    db,
    scope,
    filter,
    decodeTimestampIdCursor('workflow_attempts', query.cursor),
    query.limit + 1,
  );
  const items = rows.slice(0, query.limit);
  const last = items.at(-1);
  return {
    items: items.map(attemptView),
    nextCursor:
      rows.length > query.limit && last
        ? encodeTimestampIdCursor('workflow_attempts', {
            createdAt: last.started_at,
            id: last.id,
          })
        : null,
  };
}
export function createPerformanceReadService({
  database,
  rawReader,
  now = () => new Date(),
}: {
  database: DatabaseRuntime['db'];
  rawReader?: RawStoreReader | undefined;
  now?: () => Date;
}) {
  const settledReader =
    rawReader === undefined
      ? undefined
      : createClickHouseSettledJourneysReader(rawReader);

  function settled() {
    if (settledReader === undefined)
      throw new ConfigurationError(
        'This process has no ClickHouse reader for a workspace whose settled journeys are in ClickHouse',
      );
    return settledReader;
  }

  return {
    async journey(
      context: OrganizationAccessContext,
      params: { workspaceId: string; journeyId: string },
      query: PaginationQuery,
    ) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const pgResult = await database
        .transaction()
        .setAccessMode('read only')
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          const cutoff = await settledReadCutoff(tx, scope);
          if (await repository.journey(tx, scope, params.journeyId)) {
            return {
              kind: 'hot' as const,
              page: await page(
                tx,
                scope,
                { journeyId: params.journeyId },
                query,
              ),
            };
          }
          return { kind: 'missing' as const, cutoff };
        });
      if (pgResult.kind === 'hot') return pgResult.page;
      if (pgResult.cutoff === null) throw recordNotFound('journey');
      const reader = settled();
      const [settledHead] = await reader.findSettledJourneyHeads(
        scope,
        [params.journeyId],
        { before: pgResult.cutoff },
      );
      if (settledHead === undefined) throw recordNotFound('journey');
      const members = await reader.findSettledJourneyMembers(
        scope,
        params.journeyId,
      );
      if (members.length === 0) return { items: [], nextCursor: null };
      return database
        .transaction()
        .setAccessMode('read only')
        .setIsolationLevel('repeatable read')
        .execute((tx) =>
          page(
            tx,
            scope,
            { journeyEventIds: members.map((member) => member.event_id) },
            query,
          ),
        );
    },
    async workflow(
      context: OrganizationAccessContext,
      params: { workspaceId: string; workflowId: string },
      query: WorkflowPerformanceQuery,
    ): Promise<WorkflowPerformance> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const asOf = now();
      const window = windowOf(query, asOf);
      return database
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          if (
            !(await trackingRepository.workflow(tx, scope, params.workflowId))
          )
            throw recordNotFound('workflow');
          const tracking = await repository.trackingVersion(
            tx,
            scope,
            params.workflowId,
            query.trackingVersionId,
          );
          if (query.trackingVersionId && !tracking)
            throw recordNotFound('workflow tracking version');
          const freshness = freshnessView(
            await repository.freshness(tx, scope, asOf, {
              kind: 'workflow',
              filter: {
                ...window,
                environment: query.environment,
                workflowId: params.workflowId,
                ...(tracking === undefined
                  ? {}
                  : { trackingVersionId: tracking.id }),
              },
              tracking,
            }),
          );
          const base = {
            environment: query.environment,
            window: {
              from: window.from.toISOString(),
              to: window.to.toISOString(),
            },
            freshness,
          };
          if (!tracking)
            return {
              ...base,
              tracking: null,
              status: 'not_configured',
              counts: {
                starts: 0,
                mature: 0,
                pending: 0,
                completedWithinWindow: 0,
                completedEventually: 0,
                failed: 0,
                unknown: 0,
              },
              completionRate: null,
              attempts: { items: [], nextCursor: null },
            };
          const filter = {
            ...window,
            environment: query.environment,
            workflowId: params.workflowId,
            trackingVersionId: tracking.id,
          };
          const counts = await repository.totals(tx, scope, filter, asOf);
          return {
            ...base,
            tracking: trackingView(tracking),
            status: counts.starts === 0 ? 'no_attempts' : 'observed',
            counts,
            completionRate:
              counts.mature === 0 ||
              freshness.overdueAttempts > 0 ||
              freshness.runState === 'limited'
                ? null
                : counts.completedWithinWindow / counts.mature,
            attempts: await page(tx, scope, filter, query),
          };
        });
    },
    async plugin(
      context: OrganizationAccessContext,
      params: { workspaceId: string; pluginId: string },
      query: PerformanceWindowQuery,
    ): Promise<PluginPerformance> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const asOf = now();
      const window = windowOf(query, asOf);
      return database
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          if (!(await pluginRepository.plugin(tx, scope, params.pluginId)))
            throw recordNotFound('plugin');
          const filter = {
            ...window,
            environment: query.environment,
            pluginId: params.pluginId,
          };
          return {
            pluginId: params.pluginId,
            environment: query.environment,
            window: {
              from: window.from.toISOString(),
              to: window.to.toISOString(),
            },
            freshness: freshnessView(
              await repository.freshness(tx, scope, asOf, {
                kind: 'plugin',
                filter,
              }),
            ),
            attempts: await page(tx, scope, filter, query),
            unassignedInvocations: await repository.unassignedInvocations(
              tx,
              scope,
              filter,
            ),
          };
        });
    },
    async attempt(
      context: OrganizationAccessContext,
      params: { workspaceId: string; attemptId: string },
      query: PaginationQuery,
    ): Promise<WorkflowAttemptDetail> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      return readWorkspaceRaw(database, scope, rawReader, async (tx, raw) => {
        const attempt = await repository.attempt(tx, scope, params.attemptId);
        if (!attempt) throw recordNotFound('workflow attempt');
        const rows = await raw().evidencePage(
          scope,
          attempt,
          decodeTimestampTextCursor('workflow_attempt_evidence', query.cursor),
          query.limit + 1,
        );
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        return {
          attempt: attemptView(attempt),
          tracking: {
            id: attempt.tracking_version_id,
            version: attempt.tracking_version,
            workflowVersionId: attempt.workflow_version_id,
            namespaceId: attempt.namespace_id,
            observationSeconds: attempt.observation_seconds,
            correctionSeconds: attempt.correction_seconds,
            rules: workflowTrackingRulesSchema.parse(attempt.rules),
            effectiveAt: attempt.effective_at.toISOString(),
          },
          freshness: freshnessView(
            await repository.freshness(tx, scope, now(), {
              kind: 'attempt',
              attempt,
            }),
          ),
          evidence: {
            items: items.map(evidenceView),
            nextCursor:
              rows.length > query.limit && last
                ? encodeTimestampTextCursor('workflow_attempt_evidence', {
                    at: last.occurred_at,
                    key: last.event_id,
                  })
                : null,
          },
        };
      });
    },
  };
}
export type PerformanceReadService = ReturnType<
  typeof createPerformanceReadService
>;
