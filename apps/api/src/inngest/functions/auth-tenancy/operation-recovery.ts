import type { Inngest } from 'inngest';

import type { AuthSyncOperationRecoveryService } from '../../../modules/auth-sync-operations/recovery-service.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';

/**
 * Daily, 06:00 UTC. An operation exists only after a WorkOS call's outcome
 * was unknown, which is rare; until this runs, the action it belongs to stays
 * pending. Run the function from Inngest to recover one sooner. Its Sentry
 * monitor shares the clock.
 */
export const AUTH_SYNC_RECOVERY: ScheduledJob = {
  monitor: 'auth-sync-operation-recovery',
  crontab: '0 6 * * *',
};

/**
 * An operation recovery cannot finish waits for a person: it is logged and
 * reported on every run that finds it, since no retry settles it.
 */
export function createAuthSyncOperationRecoveryFunction(
  inngest: Inngest,
  recoveryService: AuthSyncOperationRecoveryService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'auth-sync-operation-recovery',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: AUTH_SYNC_RECOVERY.crontab }],
    },
    async ({ step, runId }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(AUTH_SYNC_RECOVERY),
      );
      const claim = await step.run('claim-due-operations', async () => ({
        operationIds: await withDatabaseErrorTranslation(() =>
          recoveryService.claimDueOperations(runId),
        ),
        ownerRunKey: runId,
      }));
      const outcomes = [];
      for (const operationId of claim.operationIds) {
        const summary = await step.run(`recover:${operationId}`, async () => {
          const recovered = await withDatabaseErrorTranslation(() =>
            recoveryService.recover(operationId, claim.ownerRunKey),
          );
          if (recovered.outcome === 'operator_required') {
            inngest.logger.error(
              { operationId, err: recovered.error },
              'auth-sync operation needs an operator',
            );
            reportException(telemetry, recovered.error);
            return { operationId, outcome: recovered.outcome };
          }
          if (recovered.gettingIn?.kind === 'workspace_deleted') {
            inngest.logger.error(
              { operationId, err: recovered.gettingIn.error },
              'Recovered organization setup has no workspace to get in to',
            );
            reportException(telemetry, recovered.gettingIn.error);
            return { operationId, outcome: recovered.outcome };
          }
          return recovered;
        });
        // Its own step: the operation above is finished, so a failed send is
        // retried from here, where recovering again would find nothing to do
        // and email nobody.
        const email =
          'invitationEmail' in summary ? summary.invitationEmail : undefined;
        if (email) {
          await step.run(`email-invitation:${operationId}`, () =>
            withDatabaseErrorTranslation(() =>
              recoveryService.emailRecoveredInvitation(email),
            ),
          );
        }
        // Its own step, for the same reason: the event's id keeps one send
        // if the create request or an earlier try already made it.
        const gettingIn =
          'gettingIn' in summary ? summary.gettingIn : undefined;
        if (gettingIn?.kind === 'ask') {
          await step.run(`ask-getting-in:${operationId}`, () =>
            recoveryService.askGettingIn(gettingIn.scope),
          );
        }
        outcomes.push({ operationId, outcome: summary.outcome });
      }
      await step.run('check-in', () => {
        telemetry.checkIn(AUTH_SYNC_RECOVERY, checkInId);
      });
      return { claimed: claim.operationIds.length, outcomes };
    },
  );
}
