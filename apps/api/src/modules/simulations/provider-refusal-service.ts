import type { WakeRunner } from './work-events.js';
import type { SimulationProviderRefusal } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import {
  countCapacityRefusalAttempts,
  countStaleSignInAttempts,
  lockExecutionById,
  recordProviderRefusal,
  replaceExecutionEnding,
} from './execution-repository.js';
import { reconcileProviderRefusal, storedRefusal } from './provider-refusal.js';
import { fingerprintsOf } from './run-fingerprints.js';
import { decideRunDisposition, type RunDisposition } from './run-policy.js';
import {
  deferQueuedRun,
  endQueuedRun,
  reopenEndedRun,
  replaceRunEnding,
} from './run-repository.js';
import type { SdkSetupGatewayCalls } from '../sdk-setup/index.js';

/**
 * A call the AI model provider refused, as the credential gateway reports it.
 *
 * Kept on its attempt as the latest refusal, which the runner's report reads
 * when the attempt ends. The gateway sends it before the agent can act on the
 * refusal, but delivery is not relied on: a refusal that arrives after its
 * attempt already closed goes through the same decision the report makes, so
 * an attempt the provider refused ends as ours whichever arrived first.
 *
 * The attempt's own ending is always reconciled. Its run's ending or backoff
 * is changed only while that attempt still owns the run -- the fence the
 * report uses, read with the run row locked -- so a late refusal from an
 * earlier attempt never touches a run that moved on. A rate limit or overload
 * defers and retries the run outside the ordinary failure budget up to the
 * capacity ceiling (including when the attempt already ended `interrupted`);
 * a credit or quota refusal ends it, since no attempt can succeed until
 * someone tops up.
 *
 * A run reconciled here is not sent to judging: judging skips a run the
 * provider refused, and one already judged stops counting with its ending.
 */
export interface SimulationProviderRefusalService {
  record(
    report: SimulationProviderRefusal,
  ): Promise<{ readonly kind: 'recorded' | 'unknown_execution' }>;
}

export function createSimulationProviderRefusalService(deps: {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly database: DatabaseRuntime['db'];
  /** The same ceiling the runner's report decides with. */
  readonly maxAttempts: number;
  /**
   * An id that is no execution may be an SDK setup attempt's, which the
   * refusal fails at once.
   */
  readonly setupAttempts?: Pick<SdkSetupGatewayCalls, 'recordRefusal'>;
  readonly now?: () => Date;
  readonly random?: () => number;
}): SimulationProviderRefusalService {
  const now = deps.now ?? (() => new Date());
  return {
    async record(report) {
      const recorded = await recordForExecution(report);
      if (recorded.kind !== 'unknown_execution' || !deps.setupAttempts)
        return recorded;
      return deps.setupAttempts.recordRefusal(report);
    },
  };

  async function recordForExecution(report: SimulationProviderRefusal) {
    const outcome = await deps.database
      .transaction()
      .execute(async (transaction) => {
        // Locks the attempt and its run together: the fence below is read
        // and acted on under the same lock.
        const execution = await lockExecutionById(
          transaction,
          report.executionId,
        );
        if (!execution) return { kind: 'unknown_execution' as const };

        const at = now();
        const scope = {
          orgId: execution.org_id,
          workspaceId: execution.workspace_id,
          runId: execution.run_id,
          executionId: execution.id,
        };
        const stored = await recordProviderRefusal(transaction, {
          ...scope,
          at: new Date(report.at),
          refusal: storedRefusal(report),
          now: at,
        });
        // Older than the refusal already kept, or after the attempt ended:
        // nothing about the attempt changes.
        if (stored === 0) return { kind: 'recorded' as const };
        // Still running: the runner's report reads it when the attempt ends.
        if (
          execution.ended_at === null ||
          execution.ending === null ||
          execution.ending_cause === null
        ) {
          return { kind: 'recorded' as const };
        }

        // Stored, so this report is the refusal standing on the attempt.
        const ending = reconcileProviderRefusal({
          ending: execution.ending,
          cause: execution.ending_cause,
          endedAt: execution.ended_at,
          refusal: {
            at: new Date(report.at),
            reason: report.reason,
            ...(report.retryAt === undefined
              ? {}
              : { retryAt: new Date(report.retryAt) }),
          },
        });
        if (ending.refusal === null) return { kind: 'recorded' as const };

        if (ending.changed) {
          await replaceExecutionEnding(transaction, {
            ...scope,
            expectedEnding: execution.ending,
            ending: ending.ending,
            cause: ending.cause,
            now: at,
          });
        }

        if (execution.current_execution_id !== execution.id) {
          return { kind: 'recorded' as const };
        }
        // Explicit cancellation always wins: a late refusal may update its
        // execution record above, but must never reopen or rewrite a
        // cancelled run.
        if (
          execution.run_state === 'ended' &&
          execution.run_ending === 'cancelled'
        ) {
          return { kind: 'recorded' as const };
        }
        const disposition = decideRunDisposition({
          ending: ending.ending,
          cause: ending.cause,
          attempt: execution.attempt,
          maxAttempts: deps.maxAttempts,
          staleSignInAttempts: await countStaleSignInAttempts(
            transaction,
            scope,
          ),
          staleSignInRenewalBlocked: false,
          capacityRefusalAttempts: await countCapacityRefusalAttempts(
            transaction,
            scope,
          ),
          providerRefusal: ending.refusal,
          providerRetryAt: ending.retryAt,
          now: at,
          random: deps.random,
        });
        const wake = await applyLateRefusalDisposition(transaction, {
          scope,
          execution,
          endedAt: execution.ended_at,
          endingChanged: ending.changed,
          disposition,
          now: at,
        });
        return { kind: 'recorded' as const, wake };
      });
    if ('wake' in outcome && outcome.wake) await deps.wakeRunner?.();
    return { kind: outcome.kind };
  }
}

type LockedExecution = NonNullable<
  Awaited<ReturnType<typeof lockExecutionById>>
>;

async function applyLateRefusalDisposition(
  transaction: DatabaseExecutor,
  input: {
    readonly scope: {
      readonly orgId: string;
      readonly workspaceId: string;
      readonly runId: string;
      readonly executionId: string;
    };
    readonly execution: LockedExecution;
    readonly endedAt: Date;
    readonly endingChanged: boolean;
    readonly disposition: RunDisposition;
    readonly now: Date;
  },
): Promise<boolean> {
  const { scope, execution, disposition, now } = input;
  if (execution.run_state === 'ended') {
    if (disposition.kind === 'requeued') {
      const reopened = await reopenEndedRun(transaction, {
        ...scope,
        retryNotBefore: disposition.retryNotBefore,
        now,
      });
      return (
        reopened > 0 &&
        (disposition.retryNotBefore === null ||
          disposition.retryNotBefore.getTime() <= now.getTime())
      );
    }
    if (input.endingChanged) {
      await replaceRunEnding(transaction, {
        ...scope,
        ending: disposition.ending,
        cause: disposition.cause,
        now,
      });
    }
    return false;
  }
  if (execution.run_state !== 'queued') return false;
  if (disposition.kind === 'requeued') {
    if (disposition.retryNotBefore !== null) {
      await deferQueuedRun(transaction, {
        ...scope,
        retryNotBefore: disposition.retryNotBefore,
        now,
      });
    }
    return false;
  }
  const fingerprints = await fingerprintsOf(transaction, scope, {
    cpus: execution.cpus,
    memoryBytes:
      execution.memory_bytes === null ? null : String(execution.memory_bytes),
    harnessVersion: execution.agent_reported_version,
  });
  await endQueuedRun(transaction, {
    ...scope,
    ending: disposition.ending,
    cause: disposition.cause,
    endedAt: input.endedAt,
    setupFingerprint: fingerprints.setup,
    agentFingerprint: fingerprints.agent,
    now,
  });
  return false;
}
