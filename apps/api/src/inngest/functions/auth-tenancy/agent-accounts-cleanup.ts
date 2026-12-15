import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { AgentAccountsCleanupService } from '../../../modules/agent-accounts/cleanup-service.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** The daily clean-up's clock, which its Sentry monitor shares. */
export const AGENT_ACCOUNTS_CLEANUP: ScheduledJob = {
  monitor: 'agent-accounts-cleanup',
  crontab: '0 3 * * *',
};

/**
 * Every day, suspends the Agentrail organizations our own agents' accounts
 * made, all but the oldest, and disables those users
 * (`modules/agent-accounts/cleanup-service.ts`). One run at a time; a second
 * run changes nothing, so a retry is safe. It checks in with its Sentry
 * monitor from inside its step.
 */
export function createAgentAccountsCleanupFunction(
  inngest: Inngest,
  service: AgentAccountsCleanupService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
) {
  return inngest.createFunction(
    {
      id: 'agent-accounts-cleanup',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: AGENT_ACCOUNTS_CLEANUP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(AGENT_ACCOUNTS_CLEANUP),
      );
      return step.run('clean-up', async () => {
        const result = await withDatabaseErrorTranslation(() => service.run());
        telemetry.checkIn(AGENT_ACCOUNTS_CLEANUP, checkInId);
        return result;
      });
    },
  );
}
