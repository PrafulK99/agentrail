import { createHash } from 'node:crypto';
import type { DatabaseRuntime, DB, Insertable } from '@agentrail/db';
import { accessContextService } from '../../access/access-context-service.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { TrackingScope } from './tracking-repository.js';
import {
  projectAttempts,
  operationKey,
  type ProjectedAttempt,
} from './project-attempts.js';
import * as repository from './projection-repository.js';

const WORK_BATCH = 100;
const FACT_LIMIT = 50_000;
const CONFIGURATION_LIMIT = 2_000;
const ATTEMPT_LIMIT = 2_000;
const EVALUATOR_VERSION = 2;
export class ProjectionSupersededError extends Error {
  constructor() {
    super(
      'Another performance projection committed; retry with a fresh snapshot.',
    );
    this.name = 'ProjectionSupersededError';
  }
}
function attemptRow(
  scope: TrackingScope,
  a: ProjectedAttempt,
  runId: string,
): Insertable<DB['workflow_attempts']> {
  const { start, evaluation: e } = a;
  if (
    start.namespace_id === null ||
    start.hash_key_id === null ||
    start.operation_hash === null
  )
    throw new InvariantViolationError(
      'A verified attempt has no operation identity.',
    );
  return {
    id: a.id,
    org_id: scope.orgId,
    workspace_id: scope.workspaceId,
    workflow_id: a.workflowId,
    tracking_version_id: a.tracking.id,
    attempt_key: a.attemptKey,
    namespace_id: start.namespace_id,
    environment: start.environment,
    hash_key_id: start.hash_key_id,
    operation_hash: start.operation_hash,
    start_event_id: start.event_id,
    started_at: start.occurred_at,
    observation_ends_at: new Date(e.observationEndsAt),
    correction_ends_at: new Date(e.correctionEndsAt),
    next_evaluation_at:
      e.nextEvaluationAt === null ? null : new Date(e.nextEvaluationAt),
    state: e.state,
    diagnostic: e.diagnostic,
    completed_at: e.completedAt === null ? null : new Date(e.completedAt),
    completed_within_window: e.completedWithinWindow,
    projection_run_id: runId,
  };
}
export function createPerformanceProjectionService({
  database,
  now = () => new Date(),
  factLimit = FACT_LIMIT,
}: {
  database: DatabaseRuntime['db'];
  now?: () => Date;
  /** Facts one projection may load before its operation is limited. */
  factLimit?: number;
}) {
  return {
    async lag() {
      const { workAt, dueAt } = await repository.oldestPending(database);
      const candidates = [workAt, dueAt].filter(
        (at): at is Date => at !== null,
      );
      const oldest =
        candidates.toSorted((a, b) => a.getTime() - b.getTime())[0] ?? null;
      return {
        oldestAt: oldest?.toISOString() ?? null,
        seconds:
          oldest === null
            ? 0
            : Math.max(0, (now().getTime() - oldest.getTime()) / 1000),
      };
    },
    pendingWorkspaces: (page: { after: string | null; limit: number }) =>
      repository.pendingWorkspaces(database, now(), page.after, page.limit),
    async enqueueDue(scope: TrackingScope) {
      return database.transaction().execute(async (tx) => {
        if (!(await accessContextService.shareLiveWorkspace(tx, scope))) return;
        await repository.enqueueDue(tx, scope, now(), WORK_BATCH);
      });
    },
    async project(scope: TrackingScope) {
      const requestedAsOf = now();
      // The snapshot and locked commit both stay inside this call; Inngest persists
      // only its result, never an incomplete set of facts between step boundaries.
      let snapshot = await database
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          if (!(await repository.liveWorkspace(tx, scope))) return null;
          const { snapshot: visibility } = await repository.readSnapshot(tx);
          const prior = await repository.latestRun(tx, scope);
          const work = await repository.pendingWork(tx, scope, WORK_BATCH);
          const first = work[0];
          if (first === undefined)
            return {
              visibility,
              prior,
              work,
              facts: [],
              existing: [],
              configurations: [],
            };
          const load = async (selected: typeof work) => {
            const ids = selected.map((w) => w.id);
            const facts = await repository.factsForWork(
              tx,
              scope,
              ids,
              factLimit + 1,
            );
            const existing =
              facts.length > factLimit
                ? []
                : await repository.attemptsForWork(
                    tx,
                    scope,
                    ids,
                    ATTEMPT_LIMIT + 1,
                  );
            const configurations =
              facts.length > factLimit || existing.length > ATTEMPT_LIMIT
                ? []
                : await repository.configurationsForWork(
                    tx,
                    scope,
                    ids,
                    CONFIGURATION_LIMIT + 1,
                  );
            return {
              visibility,
              prior,
              work: selected,
              facts,
              existing,
              configurations,
            };
          };
          const loaded = await load(work);
          if (
            loaded.facts.length <= factLimit &&
            loaded.existing.length <= ATTEMPT_LIMIT &&
            loaded.configurations.length <= CONFIGURATION_LIMIT
          )
            return loaded;
          // Retry only the oldest operation, so a large operation cannot classify
          // unrelated work as limited. Reads stay in the same consistent snapshot.
          const selected = work.filter(
            (w) => operationKey(w) === operationKey(first),
          );
          return selected.length === work.length ? loaded : load(selected);
        });
      if (snapshot === null) return { kind: 'workspace-gone' as const };
      const firstWork = snapshot.work[0];
      if (firstWork === undefined) return { kind: 'up-to-date' as const };
      // Clock skew between workers must not retract evidence in a later revision.
      const asOf = new Date(
        Math.max(
          requestedAsOf.getTime(),
          snapshot.prior?.evaluation_as_of.getTime() ?? requestedAsOf.getTime(),
        ),
      );
      const capped =
        snapshot.facts.length > factLimit ||
        snapshot.existing.length > ATTEMPT_LIMIT ||
        snapshot.configurations.length > CONFIGURATION_LIMIT;
      let attempts = capped
        ? null
        : projectAttempts({ ...snapshot, asOf, maxAssignments: factLimit });
      if (attempts === null && !capped) {
        const key = operationKey(firstWork);
        snapshot = {
          ...snapshot,
          work: snapshot.work.filter((w) => operationKey(w) === key),
          facts: snapshot.facts.filter((f) => operationKey(f) === key),
          existing: snapshot.existing.filter((a) => operationKey(a) === key),
        };
        attempts = projectAttempts({
          ...snapshot,
          asOf,
          maxAssignments: factLimit,
        });
      }
      const input = snapshot;
      const workIds = input.work.map((w) => w.id);
      const evidenceSha256 = createHash('sha256')
        .update(JSON.stringify(input.facts.map((f) => f.event_id).sort()))
        .digest('hex');
      return database.transaction().execute(async (tx) => {
        await repository.lockProjection(tx, scope);
        if (!(await accessContextService.shareLiveWorkspace(tx, scope)))
          return { kind: 'workspace-gone' as const };
        const latest = await repository.latestRun(tx, scope);
        if (latest?.id !== input.prior?.id)
          throw new ProjectionSupersededError();
        const run = await repository.insertRun(tx, {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          revision: (input.prior?.revision ?? 0) + 1,
          prior_run_id: input.prior?.id ?? null,
          state: attempts === null ? 'limited' : 'projected',
          evaluation_as_of: asOf,
          evaluator_version: EVALUATOR_VERSION,
          input_work_ids: workIds,
          evidence_event_ids: input.work.flatMap((w) =>
            w.event_id === null ? [] : [w.event_id],
          ),
          evidence_count: input.facts.length,
          evidence_sha256: evidenceSha256,
          tracking_version_ids: input.configurations.map((v) => v.id),
          attempts: attempts?.length ?? 0,
          diagnostic:
            attempts === null
              ? 'This operation exceeds projection capacity. Its evidence is retained and its cohort remains limited; other operations continue.'
              : null,
        });
        if (attempts === null) {
          await repository.acknowledgeLimitedOperation(
            tx,
            scope,
            firstWork,
            input.visibility,
            run.id,
          );
          return { kind: 'limited' as const, runId: run.id };
        }
        const rows = attempts.map((a) => attemptRow(scope, a, run.id));
        for (let i = 0; i < rows.length; i += 500) {
          // eslint-disable-next-line no-await-in-loop -- bounded bulk writes on one transaction connection
          await repository.saveAttempts(tx, rows.slice(i, i + 500));
        }
        const assignments = attempts.flatMap((a) => {
          const milestones = new Map(
            a.evaluation.milestones.map((m) => [m.eventId, m.key]),
          );
          return a.evaluation.assignedEventIds.map((eventId) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            attempt_id: a.id,
            event_id: eventId,
            milestone_key: milestones.get(eventId) ?? null,
            projection_run_id: run.id,
          }));
        });
        for (let i = 0; i < assignments.length; i += 500) {
          // eslint-disable-next-line no-await-in-loop -- classifications may move when earlier evidence arrives
          await repository.saveAssignments(tx, assignments.slice(i, i + 500));
        }
        await repository.acknowledge(tx, scope, workIds, run.id);
        return {
          kind: 'projected' as const,
          runId: run.id,
          attempts: attempts.length,
        };
      });
    },
  };
}
export type PerformanceProjectionService = ReturnType<
  typeof createPerformanceProjectionService
>;
