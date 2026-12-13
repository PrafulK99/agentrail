import type { DatabaseRuntime } from '@agentrail/db';

import {
  backfillJudgingBatch,
  type HistoricalBackfillRequest,
} from './backfill-service.js';
import { InvariantViolationError } from '../../errors/index.js';

import { JUDGED_KINDS, KIND_VERSIONS, type JudgedKind } from './catalogue.js';
import {
  type IdPage,
  listRunsFailedOnOurSide,
  listRunsOnOtherVault,
  listRunsToJudgeAgain,
  listRunsWithOutdatedVersions,
  listUnjudgedRuns,
  listWorkspacesNeedingBillingCleanup,
  listWorkspacesNeedingConclusionBackfill,
} from './history-repository.js';
import type { WorkspaceScope } from './judging-repository.js';
import { JUDGING_FAILED_ON_OUR_SIDE, JUDGING_NOT_SET_UP } from './questions.js';

/**
 * Judging history again: when a question or fact changed, when a question
 * failed, or against the workspace's latest vault version, as an operator
 * asks; and, daily, what judging left undone or failed on our side. Each
 * answer names the runs; the jobs send one judging event per run.
 */

/**
 * The causes judging stores when the failure was ours, not the run's: a
 * provider that refused our account (credit, billing, a revoked key) or kept
 * failing, our own error, or a key not set. Asking again once that is put
 * right answers the question. An answer that did not match the record, or a
 * reason against that waited on a failed final choice, is not here: the
 * first would fail the same way, and the second is asked again with its
 * final choice.
 */
const OUR_SIDE_CAUSES = [JUDGING_FAILED_ON_OUR_SIDE, JUDGING_NOT_SET_UP];

export type { IdPage };

export interface JudgingHistoryService {
  backfillHistoricalBatch(
    request: HistoricalBackfillRequest,
    page: IdPage,
  ): Promise<{ readonly updated: number; readonly next: string | null }>;
  runsToJudgeAgain(
    scope: WorkspaceScope & {
      readonly reason: 'versions' | 'failed';
      readonly kinds?: readonly JudgedKind[] | undefined;
      readonly page: IdPage;
    },
  ): Promise<{ readonly runId: string; readonly kinds: JudgedKind[] }[]>;
  /** A page of the runs whose latest judgment read another vault version. */
  runsOnOtherVault(
    scope: WorkspaceScope & {
      readonly versionId: string;
      readonly page: IdPage;
    },
  ): Promise<string[]>;
  unjudgedRuns(limit: number): Promise<
    {
      orgId: string;
      workspaceId: string;
      runId: string;
      /** The attempt that ended it. */
      executionId: string;
    }[]
  >;
  /**
   * Runs whose current answer to a kind failed on our side, with the pass
   * that failed and those kinds, oldest failure first.
   */
  failedOnOurSide(limit: number): Promise<
    {
      orgId: string;
      workspaceId: string;
      runId: string;
      passId: string;
      kinds: JudgedKind[];
    }[]
  >;
  workspacesNeedingConclusionBackfill(limit: number): Promise<WorkspaceScope[]>;
  workspacesNeedingBillingCleanup(limit: number): Promise<WorkspaceScope[]>;
  outdatedVersionRuns(limit: number): Promise<
    {
      orgId: string;
      workspaceId: string;
      runId: string;
      latestPassId: string;
      kinds: JudgedKind[];
    }[]
  >;
}

export function createJudgingHistoryService(deps: {
  readonly database: DatabaseRuntime['db'];
}): JudgingHistoryService {
  return {
    backfillHistoricalBatch(request, page) {
      return backfillJudgingBatch(deps.database, request, page);
    },
    runsToJudgeAgain(scope) {
      return listRunsToJudgeAgain(deps.database, {
        ...scope,
        versions: KIND_VERSIONS,
        kinds: scope.kinds ?? JUDGED_KINDS,
      });
    },

    runsOnOtherVault(scope) {
      return listRunsOnOtherVault(deps.database, scope);
    },

    async unjudgedRuns(limit) {
      const rows = await listUnjudgedRuns(deps.database, limit);
      return rows.map((row) => {
        if (row.current_execution_id === null) {
          throw new InvariantViolationError(
            `run ${row.id} ended without the attempt that ended it`,
          );
        }
        return {
          orgId: row.org_id,
          workspaceId: row.workspace_id,
          runId: row.id,
          executionId: row.current_execution_id,
        };
      });
    },

    async failedOnOurSide(limit) {
      const rows = await listRunsFailedOnOurSide(deps.database, {
        causes: OUR_SIDE_CAUSES,
        kinds: JUDGED_KINDS,
        limit,
      });
      return rows.map((row) => ({
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        runId: row.run_id,
        passId: row.pass_id,
        kinds: row.kinds,
      }));
    },

    async workspacesNeedingConclusionBackfill(limit) {
      const rows = await listWorkspacesNeedingConclusionBackfill(
        deps.database,
        limit,
      );
      return rows.map((row) => ({
        orgId: row.org_id,
        workspaceId: row.workspace_id,
      }));
    },

    async workspacesNeedingBillingCleanup(limit) {
      const rows = await listWorkspacesNeedingBillingCleanup(
        deps.database,
        limit,
      );
      return rows.map((row) => ({
        orgId: row.org_id,
        workspaceId: row.workspace_id,
      }));
    },

    async outdatedVersionRuns(limit) {
      const rows = await listRunsWithOutdatedVersions(deps.database, {
        versions: KIND_VERSIONS,
        limit,
      });
      return rows.map((row) => ({
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        runId: row.run_id,
        latestPassId: row.latest_pass_id,
        kinds: row.kinds,
      }));
    },
  };
}
