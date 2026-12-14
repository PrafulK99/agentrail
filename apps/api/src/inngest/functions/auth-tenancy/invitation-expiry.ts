import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { InvitationExpiryService } from '../../../modules/invitations/expiry-service.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';
import { AUTH_EVENTS_RECONCILIATION } from './events-reconciliation.js';

/**
 * Where the directory is Core's own there is no provider to reconcile with,
 * so expired invitations are marked on the reconciliation's clock by this
 * function alone. Acceptance already refuses an expired one on its own.
 */
export const INVITATION_EXPIRY: ScheduledJob = {
  monitor: 'invitation-expiry',
  crontab: AUTH_EVENTS_RECONCILIATION.crontab,
};

const DEFAULT_BATCH_SIZE = 500;

export interface InvitationExpiryDependencies {
  invitationExpiryService: InvitationExpiryService;
  now?: () => Date;
  batchSize?: number;
}

export function createInvitationExpiryFunction(
  inngest: Inngest,
  dependencies: InvitationExpiryDependencies,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
) {
  const now = dependencies.now ?? (() => new Date());
  const batchSize = dependencies.batchSize ?? DEFAULT_BATCH_SIZE;
  return inngest.createFunction(
    {
      id: 'invitation-expiry',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: INVITATION_EXPIRY.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(INVITATION_EXPIRY),
      );
      await step.run('expire-pending-invitations', () =>
        withDatabaseErrorTranslation(() =>
          dependencies.invitationExpiryService.expireBatch({
            now: now(),
            limit: batchSize,
          }),
        ),
      );
      await step.run('check-in', () => {
        telemetry.checkIn(INVITATION_EXPIRY, checkInId);
      });
      return { status: 'completed' as const };
    },
  );
}
