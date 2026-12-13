import {
  recommendationLastPassSchema,
  recommendationObservationsSchema,
  type RecommendationTestStarted,
  type RecommendationLastPass,
  type SimulationRecheckOutcome,
  type SimulationTestResult,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ConflictError,
  InvariantViolationError,
  NotFoundError,
} from '../../errors/index.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { createSimulationAnalyticsService } from '../simulation-analytics/index.js';
import type { PassRun } from '../simulation-analytics/index.js';
import type { RecordStorage } from '../simulation-judging/record-loading.js';
import type {
  SimulationTestEnded,
  SimulationTestsService,
} from '../simulation-tests/index.js';
import {
  changeStatus,
  listRows,
  lockLiveWorkspace,
  lockRecommendationForTest,
  lockRecommendationEvidence,
  readActiveEvidenceRunIds,
  readActivePairIds,
  recordRecheckHits,
  readLatestAskVersions,
  readNewestTests,
  readRecommendation,
  type Scope,
} from './repository.js';
import {
  evidenceAtRow,
  RECOMMENDATION_RESOURCE,
  RECOMMENDATION_STATUS_CHANGED,
} from './service.js';
import { enoughCleanRuns } from './status.js';

const NOT_FOUND = 'This recommendation does not exist in this workspace.';
export const RECOMMENDATION_TEST_STARTED = 'recommendation.test_started';

const RECHECK_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'recommendations-recheck' },
  authorityUserId: null,
  authenticationMode: 'system',
};

export interface RecommendationTestService {
  recheck(
    context: OrganizationAccessContext,
    workspaceId: string,
    id: string,
  ): Promise<RecommendationTestStarted>;
  /** A Recheck ended: Fixed by the same rule as the pass, or why not. */
  recheckEnded(
    event: SimulationTestEnded & { readonly recommendationId: string },
  ): Promise<SimulationRecheckOutcome>;
}

/** Why Recheck is refused on a row, or null when it is allowed. */
export function refusalOf(
  row: { readonly status: 'open' | 'fixed' | 'muted' },
  running: boolean,
): string | null {
  if (running) return 'A test of this recommendation is still running.';
  return row.status === 'muted'
    ? 'Only an open or fixed recommendation can be rechecked.'
    : null;
}

export function createRecommendationTestService(input: {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
  readonly records: RecordStorage;
  readonly tests: SimulationTestsService;
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): RecommendationTestService {
  const { database, tests, audits = auditWriter } = input;
  const now = input.now ?? (() => new Date());
  const analytics = createSimulationAnalyticsService();

  /** Reads what Recheck launches, then starts it in one transaction. */
  async function recheck(
    context: OrganizationAccessContext,
    workspaceId: string,
    id: string,
  ): Promise<RecommendationTestStarted> {
    const scope = await accessContextService.requireWorkspace(
      database,
      context,
      workspaceId,
    );
    // The asks are read before the transaction: preparing reads the vault.
    const before = await readRecommendation(database, scope, id);
    if (before === undefined) throw new NotFoundError(NOT_FOUND);
    const observations = recommendationObservationsSchema.parse(
      before.observations,
    );
    const asks = await readLatestAskVersions(
      database,
      scope,
      observations.map((o) => o.runId),
    );
    if (asks.length === 0)
      throw new ConflictError(
        'This recommendation has no live scenario with an active agent and model to recheck.',
      );
    const prepared = await tests.prepare(scope, asks);
    const at = now();
    const outcome = await database.transaction().execute(async (tx) => {
      // A workspace deleted after the access check, while preparing read
      // its vault, launches nothing.
      if (!(await lockLiveWorkspace(tx, scope)))
        throw new NotFoundError(NOT_FOUND);
      const row = await lockRecommendationForTest(tx, scope, id);
      if (row === undefined) throw new NotFoundError(NOT_FOUND);
      const [newest] = await readNewestTests(tx, scope, [id]);
      const refused = refusalOf(row, newest?.ended_at === null);
      if (refused !== null) throw new ConflictError(refused);
      const started = await tests.startTest(tx, prepared, {
        owner: { kind: 'recommendation', id },
        problemPairs: recommendationLastPassSchema
          .parse(row.last_pass)
          .pairs.filter((p) => p.hit > 0)
          .map((p) => p.agentModelId),
        rules: null,
        sideARules: null,
        attribution: context.attribution,
        now: at,
      });
      await audits.append(tx, {
        orgId: scope.orgId,
        attribution: context.attribution,
        action: RECOMMENDATION_TEST_STARTED,
        resourceType: RECOMMENDATION_RESOURCE,
        resourceId: id,
        metadata: {
          workspaceId: scope.workspaceId,
          testId: started.testId,
          action: 'recheck',
          runs: started.runs,
        },
        correlationId: null,
      });
      return started;
    });
    await input.wakeRunner?.();
    return outcome;
  }

  return {
    recheck,

    async recheckEnded(event) {
      const scope: Scope = {
        orgId: event.orgId,
        workspaceId: event.workspaceId,
      };
      const [row] = await listRows(database, scope, { testId: event.testId });
      if (row === undefined)
        throw new InvariantViolationError(
          `Recheck ${event.testId} has no recommendation in its workspace.`,
        );
      const runs = await analytics.readPassRuns(database, scope, {
        testId: event.testId,
        liveScenariosOnly: true,
      });
      const evidence = await evidenceAtRow(input, scope, row, runs);
      return database.transaction().execute(async (tx) => {
        // A pass may have moved the test after this statement's snapshot
        // but before the lock was granted. Read the owner again in that case.
        const locked =
          (await lockRecommendationEvidence(tx, scope, event.testId)) ??
          (await lockRecommendationEvidence(tx, scope, event.testId));
        if (locked === undefined)
          throw new InvariantViolationError(
            `Recheck ${event.testId} has no recommendation in its workspace.`,
          );
        const observed = recommendationObservationsSchema.parse(
          locked.observations,
        );
        const activePairs = await readActivePairIds(tx);
        const liveRuns = await readActiveEvidenceRunIds(tx, scope, [
          ...observed.map((o) => o.runId),
          ...runs.map((run) => run.runId),
        ]);
        const eligible = runs.filter(
          (run) => activePairs.has(run.agentModelId) && liveRuns.has(run.runId),
        );
        const hitIds = new Set(evidence?.hitRunIds);
        const reachedIds = new Set(evidence?.reachedRunIds);
        const pairs = recheckPairs(
          eligible,
          locked.last_seen_at,
          reachedIds,
          hitIds,
        );
        const outcome = recheckOutcome(
          eligible.length,
          pairs,
          observed
            .filter(
              (o) => activePairs.has(o.agentModelId) && liveRuns.has(o.runId),
            )
            .map((o) => o.agentModelId),
        );
        const recheck: NonNullable<SimulationTestResult['recheck']> = {
          outcome,
          pairs,
        };
        await tests.recordRecheck(
          tx,
          { ...scope, testId: event.testId },
          recheck,
        );

        if (outcome === 'still_hit' && evidence !== undefined) {
          const hits = eligible.filter((run) => hitIds.has(run.runId));
          const hitRunIds = new Set(hits.map((run) => run.runId));
          await recordRecheckHits(tx, scope, {
            id: locked.id,
            now: now(),
            lastSeenAt: new Date(
              Math.max(
                locked.last_seen_at.getTime(),
                ...hits.map((run) => run.endedAt.getTime()),
              ),
            ),
            observations: [
              ...observed.filter((o) => !hitRunIds.has(o.runId)),
              ...evidence.observations.filter((o) => hitRunIds.has(o.runId)),
            ],
          });
        }
        if (outcome !== 'fixed' || locked.status !== 'open') return outcome;
        const at = now();
        const changed = await changeStatus(tx, scope, {
          id: locked.id,
          expected: ['open'],
          fields: buildStatusChange({
            status: 'fixed',
            changedBy: null,
            now: at,
          }),
          setBy: { by: 'recheck', testId: event.testId },
          cameBack: false,
          mutedReason: null,
        });
        if (changed)
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: RECHECK_ATTRIBUTION,
            action: RECOMMENDATION_STATUS_CHANGED,
            resourceType: RECOMMENDATION_RESOURCE,
            resourceId: locked.id,
            metadata: {
              from: 'open',
              to: 'fixed',
              testId: event.testId,
              workspaceId: scope.workspaceId,
            },
            correlationId: null,
          });
        return outcome;
      });
    },
  };
}

/** Count positive hits and only clean reaches that started after the latest hit. */
export function recheckPairs(
  runs: readonly PassRun[],
  lastSeenAt: Date,
  reachedIds: ReadonlySet<string>,
  hitIds: ReadonlySet<string>,
): RecommendationLastPass['pairs'] {
  const counts = new Map<
    string,
    { agentModelId: string; reached: number; hit: number }
  >();
  for (const run of runs) {
    const hit = hitIds.has(run.runId);
    if (!hit && (run.startedAt <= lastSeenAt || !reachedIds.has(run.runId)))
      continue;
    const pair = counts.get(run.agentModelId) ?? {
      agentModelId: run.agentModelId,
      reached: 0,
      hit: 0,
    };
    pair.reached += 1;
    if (hit) pair.hit += 1;
    counts.set(run.agentModelId, pair);
  }
  return [...counts.values()];
}

/**
 * Fixed when none of the Recheck's runs hit the problem and every
 * pair that had hit it has at least two runs that reached its place.
 */
export function recheckOutcome(
  countedRuns: number,
  pairs: readonly {
    readonly agentModelId: string;
    readonly reached: number;
    readonly hit: number;
  }[],
  hitBefore: readonly string[],
): SimulationRecheckOutcome {
  if (countedRuns === 0) return 'no_pair_completed';
  if (pairs.some((p) => p.hit > 0)) return 'still_hit';
  if (pairs.every((p) => p.reached === 0)) return 'none_reached';
  const enough = enoughCleanRuns(
    new Set(hitBefore),
    new Map(pairs.map((pair) => [pair.agentModelId, pair.reached])),
  );
  return enough ? 'fixed' : 'too_few_reached';
}
