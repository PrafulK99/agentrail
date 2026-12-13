import {
  sql,
  type DatabaseExecutor,
  type DatabaseRuntime,
} from '@agentrail/db';

import type { AuditWriter } from '../../audit/audit-writer.js';
import { reconcileRunLedger } from '../simulations/run-ledger.js';
import { supportAttribution } from './support-context.js';

export const ORGANIZATION_RUNS_STOPPED_AUDIT =
  'support.organization_runs_stopped';

/**
 * Inngest event emitted when support stops all runs for an organization
 * (explicitly, on suspension, or on soft-delete). Long-running Brand Vault
 * and workflow-generation functions listen for it via `cancelOn` matched on
 * `orgId`, which triggers their `*-cancelled` handlers to stop Vercel
 * sandboxes and close open rows.
 */
export const ORGANIZATION_RUNS_STOPPED = 'admin/organization.runs-stopped';

export interface ActiveBrandVaultResearchRun {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
}

export type BrandVaultRunCanceller = (input: {
  readonly orgId: string;
  readonly researchRuns: readonly ActiveBrandVaultResearchRun[];
}) => Promise<void>;

export interface StopOrganizationRunsResult {
  readonly orgId: string;
  readonly stopped: {
    readonly simulationRuns: number;
    readonly simulationExecutions: number;
    readonly readinessScans: number;
    readonly sdkSetupAttempts: number;
    readonly askAgentrailAnswers: number;
    readonly brandVaultRuns: number;
  };
}

const STOP_CAUSE = 'Stopped by support';
const STOP_SENTENCE = 'Stopped by support.';
const STOP_FINGERPRINT = '0'.repeat(64);

async function stopActiveAskAgentrailAnswers(
  tx: DatabaseExecutor,
  orgId: string,
): Promise<number> {
  const activeQuestions = await tx
    .selectFrom('conversation_events as q')
    .select(['q.id', 'q.org_id', 'q.workspace_id', 'q.conversation_id'])
    .where('q.org_id', '=', orgId)
    .where('q.kind', '=', 'question')
    .where(
      sql<boolean>`not exists (
        select 1
        from conversation_events as e
        where e.org_id = q.org_id
          and e.workspace_id = q.workspace_id
          and e.conversation_id = q.conversation_id
          and e.kind in ('answer_ended', 'stop')
          and e.id > q.id
      )`,
    )
    .execute();

  if (activeQuestions.length === 0) return 0;

  await tx
    .insertInto('conversation_events')
    .values(
      activeQuestions.map((question) => ({
        org_id: question.org_id,
        workspace_id: question.workspace_id,
        conversation_id: question.conversation_id,
        kind: 'stop' as const,
        payload: { questionId: question.id },
      })),
    )
    .execute();

  return activeQuestions.length;
}

/**
 * Stops every queued or running job for an organization across simulations,
 * readiness scans, SDK setup attempts, Ask Agentrail answers, and Brand Vault
 * discovery/research/capture/attempt runs.
 *
 * Database mutations and the `support.organization_runs_stopped` audit event
 * commit in one transaction; Inngest cancel events are emitted after commit so
 * no network call runs while holding transaction locks.
 */
export async function stopOrganizationRuns(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly audits: AuditWriter;
    readonly now: () => Date;
    readonly cancelBrandVaultRuns?: BrandVaultRunCanceller;
  },
  input: {
    readonly orgId: string;
    readonly operatorRef: string;
    readonly reasonCode: string;
    readonly ticketRef: string | null;
    readonly executionId?: string;
    /**
     * Whether to append `support.organization_runs_stopped` even when nothing
     * was queued or running (default true for explicit stop-runs calls; false
     * when cascaded from suspend/delete so an idle org keeps one audit fact).
     */
    readonly recordWhenEmpty?: boolean;
  },
): Promise<StopOrganizationRunsResult> {
  const at = deps.now();

  const { stopped, researchRuns } = await deps.database
    .transaction()
    .execute(async (tx) => {
      const closedExecutions = await tx
        .updateTable('simulation_executions')
        .set({
          ending: 'cancelled',
          ending_cause: STOP_CAUSE,
          ended_at: at,
          closed_by: 'lease_sweep',
          record_parts: {},
          updated_at: at,
        })
        .where('org_id', '=', input.orgId)
        .where('ended_at', 'is', null)
        .executeTakeFirst();

      const endedSimRuns = await tx
        .updateTable('simulation_runs')
        .set({
          state: 'ended',
          ending: 'cancelled',
          ending_cause: STOP_CAUSE,
          ended_at: at,
          current_execution_id: null,
          setup_fingerprint: STOP_FINGERPRINT,
          agent_fingerprint: STOP_FINGERPRINT,
          updated_at: at,
        })
        .where('org_id', '=', input.orgId)
        .where('state', 'in', ['queued', 'running'])
        .returning('id')
        .execute();
      // A cancelled run no longer counts toward the month's runs.
      await reconcileRunLedger(tx, {
        orgId: input.orgId,
        runIds: endedSimRuns.map((run) => run.id),
      });

      // `agent_readiness_scans_claim_check` requires claimed_at, worker_id,
      // and budget_seconds to be non-null whenever state <> 'waiting'.
      const endedWaitingScans = await tx
        .updateTable('agent_readiness_scans')
        .set({
          state: 'ended',
          ending: 'interrupted',
          ending_cause: STOP_CAUSE,
          ended_at: at,
          claimed_at: at,
          worker_id: 'support-stop',
          budget_seconds: 1,
          updated_at: at,
        })
        .where('org_id', '=', input.orgId)
        .where('state', '=', 'waiting')
        .executeTakeFirst();

      const endedRunningScans = await tx
        .updateTable('agent_readiness_scans')
        .set({
          state: 'ended',
          ending: 'interrupted',
          ending_cause: STOP_CAUSE,
          ended_at: at,
          updated_at: at,
        })
        .where('org_id', '=', input.orgId)
        .where('state', '=', 'running')
        .executeTakeFirst();

      // `sdk_setup_attempts_mode_status_check` allows `failed` only for cloud
      // attempts; queued local attempts end as `superseded`.
      const failedCloudAttempts = await tx
        .updateTable('sdk_setup_attempts')
        .set({
          status: 'failed',
          failure: 'interrupted',
          failure_sentence: STOP_SENTENCE,
          runner_id: null,
          lease_expires_at: null,
          status_changed_at: at,
          status_changed_by: null,
          updated_at: at,
        })
        .where('org_id', '=', input.orgId)
        .where('mode', '=', 'cloud')
        .where('status', 'in', ['queued', 'running'])
        .executeTakeFirst();

      const supersededLocalAttempts = await tx
        .updateTable('sdk_setup_attempts')
        .set({
          status: 'superseded',
          status_changed_at: at,
          status_changed_by: null,
          updated_at: at,
        })
        .where('org_id', '=', input.orgId)
        .where('mode', '=', 'local')
        .where('status', '=', 'queued')
        .executeTakeFirst();

      const askAgentrailAnswers = await stopActiveAskAgentrailAnswers(
        tx,
        input.orgId,
      );

      const activeResearchRuns = await tx
        .selectFrom('brand_research_runs')
        .select(['id', 'org_id', 'workspace_id'])
        .where('org_id', '=', input.orgId)
        .where('ended_at', 'is', null)
        .execute();

      const activeCaptureCount = await tx
        .selectFrom('brand_capture_requests')
        .select(({ fn }) => fn.countAll<string>().as('count'))
        .where('org_id', '=', input.orgId)
        .where('ended_at', 'is', null)
        .executeTakeFirstOrThrow();
      const activeAttemptCount = await tx
        .selectFrom('brand_attempts')
        .select(({ fn }) => fn.countAll<string>().as('count'))
        .where('org_id', '=', input.orgId)
        .where('ended_at', 'is', null)
        .executeTakeFirstOrThrow();

      const counts = {
        simulationRuns: endedSimRuns.length,
        simulationExecutions: Number(closedExecutions.numUpdatedRows),
        readinessScans:
          Number(endedWaitingScans.numUpdatedRows) +
          Number(endedRunningScans.numUpdatedRows),
        sdkSetupAttempts:
          Number(failedCloudAttempts.numUpdatedRows) +
          Number(supersededLocalAttempts.numUpdatedRows),
        askAgentrailAnswers,
        brandVaultRuns:
          activeResearchRuns.length +
          Number(activeCaptureCount.count) +
          Number(activeAttemptCount.count),
      };

      const totalStopped =
        counts.simulationRuns +
        counts.simulationExecutions +
        counts.readinessScans +
        counts.sdkSetupAttempts +
        counts.askAgentrailAnswers +
        counts.brandVaultRuns;

      if (totalStopped > 0 || input.recordWhenEmpty !== false) {
        await deps.audits.append(tx, {
          orgId: input.orgId,
          attribution: supportAttribution(input.operatorRef),
          action: ORGANIZATION_RUNS_STOPPED_AUDIT,
          resourceType: 'organization',
          resourceId: input.orgId,
          metadata: {
            reasonCode: input.reasonCode,
            ticketRef: input.ticketRef,
            ...(input.executionId ? { executionId: input.executionId } : {}),
            ...counts,
          },
          correlationId: null,
        });
      }

      return {
        stopped: counts,
        researchRuns: activeResearchRuns.map((row) => ({
          orgId: row.org_id,
          workspaceId: row.workspace_id,
          runId: row.id,
        })),
      };
    });

  await deps.cancelBrandVaultRuns?.({
    orgId: input.orgId,
    researchRuns,
  });

  return { orgId: input.orgId, stopped };
}
