import type {
  SimulationProviderRefusal,
  SimulationUsageReport,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import { spendFor } from '../../ports/model-spend.js';
import { type pricesForCall, recordModelSpend } from '../model-spend/index.js';
import {
  countSetupWork,
  endAttemptsOfEndedConnections,
  expireLapsedLeases,
  failAttempt,
  findAttemptScope,
  giveUpPublishing,
  listPublishingSince,
  lockAttemptById,
  replaceFailure,
} from './attempt-repository.js';
import type { SdkSetupCaps } from './attempt-settings.js';
import type { SdkSetupSwitch } from './availability.js';
import { ATTEMPT_SENTENCES } from './domain/attempt-sentences.js';
import type { SdkSetupAttemptEvents } from './events.js';

/**
 * What keeps Cloud attempts moving with no runner or Admin asking: the wake's count, the lease
 * sweep, and the credential gateway's usage and refusal reports. None asks
 * whether setup is available but the count's `waiting`, so what is in flight
 * drains with the switch off or an organization off the allowlist.
 */

/** What the wake asks Batch for: `wakeBatchWorkers`' input (`batch-work.ts`). */
export interface SdkSetupWorkService {
  count(): Promise<{ readonly waiting: number; readonly running: number }>;
}

export function createSdkSetupWorkService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly setup: SdkSetupSwitch | undefined;
  readonly caps: SdkSetupCaps;
}): SdkSetupWorkService {
  return {
    async count() {
      const { setup } = deps;
      // Switched off, nothing is claimable: no job is asked for, and a job's
      // end or the sweep cannot start another that claims nothing.
      if (setup === undefined || !setup.enabled)
        return { waiting: 0, running: 0 };
      return countSetupWork(deps.database, {
        organizationIds:
          setup.organizationIds === null ? null : [...setup.organizationIds],
        runningCap: deps.caps.runningPerWorkspace,
      });
    },
  };
}

/**
 * How long an attempt may stay `publishing` before its hand-off is sent
 * again, and before it is given up. A publish writes one file at a time
 * under GitHub's 80 writes a minute, one publish at a time per connection,
 * so a plan's publishes can queue for minutes; an hour is past any of them.
 */
export const PUBLISH_RESEND_AFTER_MS = 10 * 60 * 1000;
export const PUBLISH_GIVE_UP_AFTER_MS = 60 * 60 * 1000;

/** How many attempts one sweep ends at each step. Bounds the job, not the queue. */
const SWEEP_BATCH = 100;

/** An attempt the sweep ended, by its id and the tenant its row names. */
export interface SweptAttempt {
  readonly attemptId: string;
  readonly orgId: string;
  readonly workspaceId: string;
}

export interface SdkSetupSweepResult {
  /** The customer's own state (a disconnect): counted, not reported. */
  readonly connectionEnded: number;
  /** Each a failure of ours, which the sweep's function reports. */
  readonly leaseExpired: readonly SweptAttempt[];
  readonly gaveUp: readonly SweptAttempt[];
  readonly resent: number;
}

/** A runner stopped renewing a running attempt's lease: its host died or lost the API. */
export class SdkSetupLeaseExpiredError extends Error {
  override readonly name = 'SdkSetupLeaseExpiredError';

  constructor(readonly attemptId: string) {
    super(
      `SDK setup attempt ${attemptId} ended lease_expired: its runner stopped renewing its lease`,
    );
  }
}

/** An attempt stayed publishing past the give-up time: its publish never finished. */
export class SdkSetupPublishGaveUpError extends Error {
  override readonly name = 'SdkSetupPublishGaveUpError';

  constructor(readonly attemptId: string) {
    super(
      `SDK setup attempt ${attemptId} ended publish_gave_up: it was publishing for over an hour`,
    );
  }
}

export interface SdkSetupSweep {
  /**
   * In this order: Cloud attempts whose plan's connection ended
   * end `connection_ended`; running attempts whose lease lapsed end
   * `lease_expired`; attempts `publishing` too long are given up, and those
   * `publishing` a while have their hand-off sent again; then the wake.
   */
  sweep(): Promise<SdkSetupSweepResult>;
}

export function createSdkSetupSweep(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly events: SdkSetupAttemptEvents;
  readonly now?: () => Date;
}): SdkSetupSweep {
  const now = deps.now ?? (() => new Date());
  return {
    async sweep() {
      const at = now();
      const ended = await endAttemptsOfEndedConnections(deps.database, {
        sentence: ATTEMPT_SENTENCES.connection_ended,
        now: at,
        limit: SWEEP_BATCH,
      });
      const expired = await expireLapsedLeases(deps.database, {
        sentence: ATTEMPT_SENTENCES.lease_expired,
        now: at,
        limit: SWEEP_BATCH,
      });
      const gaveUp = await giveUpPublishing(deps.database, {
        before: new Date(at.getTime() - PUBLISH_GIVE_UP_AFTER_MS),
        sentence: ATTEMPT_SENTENCES.publish_gave_up,
        now: at,
        limit: SWEEP_BATCH,
      });
      const waiting = await listPublishingSince(deps.database, {
        before: new Date(at.getTime() - PUBLISH_RESEND_AFTER_MS),
        limit: SWEEP_BATCH,
      });
      // Under the hand-off's own id, which Inngest drops if the first one
      // arrived: only a lost one goes through.
      for (const attempt of waiting)
        // eslint-disable-next-line no-await-in-loop -- one send at a time, so a failure stops the rest for the step's retry
        await deps.events.attemptReported({
          schemaVersion: 1,
          orgId: attempt.org_id,
          workspaceId: attempt.workspace_id,
          attemptId: attempt.id,
        });
      await deps.events.workAvailable();
      const swept = (rows: typeof expired): SweptAttempt[] =>
        rows.map((row) => ({
          attemptId: row.id,
          orgId: row.org_id,
          workspaceId: row.workspace_id,
        }));
      return {
        connectionEnded: ended.length,
        leaseExpired: swept(expired),
        gaveUp: swept(gaveUp),
        resent: waiting.length,
      };
    },
  };
}

/**
 * The credential gateway's reports for an id its run token names that is no
 * simulation execution: the simulation routes ask these after
 * their own lookup misses, as #514's fall-through did.
 */
export interface SdkSetupGatewayCalls {
  /**
   * A call's spend in `model_spend` under the attempt, once per call id.
   * `call_id_missing` when the report carries none: its spend could not be
   * deduplicated, so it is refused and logged, not recorded twice.
   */
  recordUsage(input: {
    readonly report: SimulationUsageReport;
    readonly callId: string | undefined;
    readonly prices: ReturnType<typeof pricesForCall>;
  }): Promise<{
    readonly kind: 'recorded' | 'unknown_execution' | 'call_id_missing';
  }>;
  /**
   * The provider refused Agentrail's calls: a running attempt
   * fails `provider_refused` at once, and its runner stops at its next
   * heartbeat; an attempt that ended `agent_ended` or `no_result` takes
   * `provider_refused` as its reason; any other ending stays.
   */
  recordRefusal(
    report: SimulationProviderRefusal,
  ): Promise<{ readonly kind: 'recorded' | 'unknown_execution' }>;
  /** Whether the id is an attempt's: the persona route answers its agent that no one is there. */
  isAttempt(attemptId: string): Promise<boolean>;
}

export function createSdkSetupGatewayCalls(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly events: Pick<SdkSetupAttemptEvents, 'workAvailable'>;
  readonly now?: () => Date;
}): SdkSetupGatewayCalls {
  const now = deps.now ?? (() => new Date());
  return {
    async recordUsage({ report, callId, prices }) {
      const attempt = await findAttemptScope(deps.database, report.executionId);
      if (attempt === undefined) return { kind: 'unknown_execution' };
      if (callId === undefined) return { kind: 'call_id_missing' };
      await recordModelSpend(deps.database, {
        attribution: spendFor.sdkSetupAttempt(
          { orgId: attempt.org_id, workspaceId: attempt.workspace_id },
          attempt.id,
        ),
        callId,
        provider: report.provider,
        model: report.model,
        occurredAt: new Date(report.answeredAt),
        amount: { tokens: report, prices },
      });
      return { kind: 'recorded' };
    },

    async isAttempt(attemptId) {
      return (await findAttemptScope(deps.database, attemptId)) !== undefined;
    },

    async recordRefusal(report) {
      const freed = await deps.database.transaction().execute(async (trx) => {
        const attempt = await lockAttemptById(trx, report.executionId);
        if (attempt === undefined) return undefined;
        const scope = {
          orgId: attempt.org_id,
          workspaceId: attempt.workspace_id,
        };
        const at = now();
        if (attempt.status === 'running')
          return failAttempt(trx, scope, {
            attemptId: attempt.id,
            from: ['running'],
            failure: 'provider_refused',
            sentence: ATTEMPT_SENTENCES.provider_refused,
            now: at,
          });
        await replaceFailure(trx, scope, {
          attemptId: attempt.id,
          from: ['agent_ended', 'no_result'],
          failure: 'provider_refused',
          sentence: ATTEMPT_SENTENCES.provider_refused,
          now: at,
        });
        return false;
      });
      if (freed === undefined) return { kind: 'unknown_execution' };
      if (freed) await deps.events.workAvailable();
      return { kind: 'recorded' };
    },
  };
}
