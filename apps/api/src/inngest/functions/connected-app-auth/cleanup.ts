import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { SignInCleanupService } from '../../../modules/connected-app-auth/index.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** The cleanup's clock, which its Sentry monitor shares. */
export const SIGN_IN_CLEANUP: ScheduledJob = {
  monitor: 'connected-app-auth-cleanup',
  crontab: '20 3 * * *',
};

/**
 * Deletes the MCP and CLI sign-in server's ended records once a day. `concurrency: 1` because
 * two copies would only contend over the same rows. A run that succeeds
 * checks in with Sentry; one that stops running goes quiet, and Sentry raises
 * the missed check-in.
 */
export function createSignInCleanupFunction(
  inngest: Inngest,
  services: { readonly cleanup: SignInCleanupService },
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'connected-app-auth-cleanup',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: SIGN_IN_CLEANUP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(SIGN_IN_CLEANUP),
      );
      return step.run('delete-ended-records', async () => {
        const deleted = await withDatabaseErrorTranslation(() =>
          services.cleanup.deleteEnded(),
        );
        inngest.logger.info({ deleted }, 'Ended sign-in records deleted');
        telemetry.checkIn(SIGN_IN_CLEANUP, checkInId);
        return { deleted };
      });
    },
  );
}
