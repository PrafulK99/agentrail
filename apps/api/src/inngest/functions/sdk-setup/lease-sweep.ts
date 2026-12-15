import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  SdkSetupLeaseExpiredError,
  SdkSetupPublishGaveUpError,
  type SdkSetupSweep,
} from '../../../modules/sdk-setup/index.js';
import {
  currentCorrelation,
  withCorrelation,
} from '../../../observability/correlation.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';

/** The sweep's clock, which its Sentry monitor shares so the two never drift. */
export const SDK_SETUP_LEASE_SWEEP: ScheduledJob = {
  monitor: 'sdk-setup-lease-sweep',
  crontab: '*/5 * * * *',
};

/**
 * `sdk-setup-lease-sweep`:
 * ends the Cloud attempts nothing else will end. A lease that lapses does
 * nothing by itself, a connection can end under a queued attempt, and a
 * hand-off to the publish can be lost; without this, each would leave its
 * repository live for good, which blocks running it again.
 *
 * It asks nothing of the switch or the allowlist, so what is in flight
 * drains when either takes setup away, and it wakes the setup
 * pool last, which recounts with the switch.
 *
 * `concurrency: 1`: two copies would only contend over the same rows, each
 * ended by a conditional update. Each attempt ended `lease_expired` or
 * `publish_gave_up` is a failure of ours and is reported by name; one ended
 * with its connection is the customer's doing and is only logged. Each
 * successful sweep checks in with Sentry, so a sweep that stops running
 * raises the missed check-in.
 */
export function createSdkSetupLeaseSweepFunction(
  inngest: Inngest,
  sweep: SdkSetupSweep,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'sdk-setup-lease-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: SDK_SETUP_LEASE_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(SDK_SETUP_LEASE_SWEEP),
      );
      return step.run('end-stalled-attempts', async () => {
        const swept = await withDatabaseErrorTranslation(() => sweep.sweep());
        if (swept.connectionEnded > 0)
          inngest.logger.warn(
            { connectionEnded: swept.connectionEnded },
            'SDK setup sweep ended attempts whose connection ended',
          );
        // Ours to look at, each one: a runner that died, a publish that
        // never finished. Reported under the attempt's own tenant, since a
        // scheduled job names none.
        for (const [attempts, ended] of [
          [
            swept.leaseExpired,
            (id: string) => new SdkSetupLeaseExpiredError(id),
          ],
          [swept.gaveUp, (id: string) => new SdkSetupPublishGaveUpError(id)],
        ] as const) {
          for (const attempt of attempts) {
            const error = ended(attempt.attemptId);
            withCorrelation(
              {
                ...currentCorrelation(),
                orgId: attempt.orgId,
                workspaceId: attempt.workspaceId,
              },
              () => {
                inngest.logger.error(
                  { err: error, attemptId: attempt.attemptId },
                  'SDK setup sweep ended an attempt',
                );
                reportException(telemetry, error);
              },
            );
          }
        }
        telemetry.checkIn(SDK_SETUP_LEASE_SWEEP, checkInId);
        return {
          connectionEnded: swept.connectionEnded,
          leaseExpired: swept.leaseExpired.length,
          gaveUp: swept.gaveUp.length,
          resent: swept.resent,
        };
      });
    },
  );
}
