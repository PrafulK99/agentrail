import type { Inngest } from 'inngest';
import { NonRetriableError, RetryAfterError } from 'inngest';

import type { AuthEventReconciliationService } from '../../../modules/auth-events/reconciliation-service.js';
import { AuthEventCheckpointConfigurationError } from '../../../modules/auth-events/reconciliation-service.js';
import type { InvitationExpiryService } from '../../../modules/invitations/expiry-service.js';
import { ExternalAuthAdapterError } from '../../../ports/external-auth-error.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/**
 * Twice a day, 06:00 and 18:00 UTC. The webhook is how WorkOS changes arrive;
 * this catches one it missed, and marks expired invitations, which acceptance
 * already refuses on its own. Its Sentry monitor shares the clock.
 */
export const AUTH_EVENTS_RECONCILIATION: ScheduledJob = {
  monitor: 'auth-events-reconciliation',
  crontab: '0 6,18 * * *',
};

const DEFAULT_MAX_PAGES = 10;
const DEFAULT_INVITATION_EXPIRY_BATCH_SIZE = 500;

export interface AuthEventsReconciliationDependencies {
  reconciliationService: AuthEventReconciliationService;
  invitationExpiryService: InvitationExpiryService;
  now?: () => Date;
  maxPages?: number;
  invitationExpiryBatchSize?: number;
}

/**
 * Reconciliation stopped on a failure the same call meets on every attempt:
 * WorkOS answered outside its contract, refused the request or our keys, or
 * the checkpoint is misconfigured. Inngest stops at the first attempt.
 */
export class AuthEventsReconciliationError extends NonRetriableError {
  override readonly name = 'AuthEventsReconciliationError';
}

function classifyError(error: unknown): never {
  if (
    error instanceof ExternalAuthAdapterError &&
    error.kind === 'rate_limited'
  ) {
    throw new RetryAfterError(
      'External-auth Events API rate limited reconciliation',
      error.retryAfterMs ?? 60_000,
      { cause: error },
    );
  }
  if (
    error instanceof AuthEventCheckpointConfigurationError ||
    (error instanceof ExternalAuthAdapterError &&
      (error.kind === 'contract_mismatch' ||
        error.kind === 'authentication_or_configuration' ||
        error.kind === 'invalid_request'))
  ) {
    throw new AuthEventsReconciliationError(
      'Auth-event reconciliation contract failed',
      { cause: error },
    );
  }
  throw error;
}

export function createAuthEventsReconciliation(
  dependencies: AuthEventsReconciliationDependencies,
) {
  const now = dependencies.now ?? (() => new Date());
  const maxPages = dependencies.maxPages ?? DEFAULT_MAX_PAGES;
  const invitationExpiryBatchSize =
    dependencies.invitationExpiryBatchSize ??
    DEFAULT_INVITATION_EXPIRY_BATCH_SIZE;

  return async function reconcileAuthEvents() {
    const runToken = dependencies.reconciliationService.createRunToken();
    const claim = await dependencies.reconciliationService.claimRun({
      runToken,
      now: now(),
    });
    if (claim.outcome === 'not_claimed')
      return { status: 'not_claimed' as const };
    let leaseLost = false;
    try {
      if (claim.outcome === 'claimed') {
        for (let page = 0; page < maxPages; page += 1) {
          const outcome = await dependencies.reconciliationService
            .reconcileOnePage({ runToken, now: now() })
            .catch(classifyError);
          if (outcome.outcome === 'lease_lost') {
            leaseLost = true;
            break;
          }
          if (outcome.outcome === 'no_window') break;
        }
      }
      if (!leaseLost) {
        await dependencies.invitationExpiryService.expireBatch({
          now: now(),
          limit: invitationExpiryBatchSize,
        });
      }
      return {
        status: leaseLost ? ('lease_lost' as const) : ('completed' as const),
      };
    } finally {
      await dependencies.reconciliationService.releaseRun({
        runToken,
        now: now(),
      });
    }
  };
}

export function createAuthEventsReconciliationFunction(
  inngest: Inngest,
  dependencies: AuthEventsReconciliationDependencies,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
) {
  const now = dependencies.now ?? (() => new Date());
  const maxPages = dependencies.maxPages ?? DEFAULT_MAX_PAGES;
  const invitationExpiryBatchSize =
    dependencies.invitationExpiryBatchSize ??
    DEFAULT_INVITATION_EXPIRY_BATCH_SIZE;

  return inngest.createFunction(
    {
      id: 'auth-events-reconciliation',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: AUTH_EVENTS_RECONCILIATION.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(AUTH_EVENTS_RECONCILIATION),
      );
      const claim = await step.run('claim-reconciliation', async () => {
        const runToken = dependencies.reconciliationService.createRunToken();
        const result = await withDatabaseErrorTranslation(() =>
          dependencies.reconciliationService.claimRun({ runToken, now: now() }),
        ).catch(classifyError);
        return { ...result, runToken };
      });
      // A run that finds another holding the lease still ran on time.
      if (claim.outcome === 'not_claimed') {
        await step.run('check-in', () => {
          telemetry.checkIn(AUTH_EVENTS_RECONCILIATION, checkInId);
        });
        return { status: 'not_claimed' as const };
      }

      let leaseLost = false;
      if (claim.outcome === 'claimed') {
        for (let page = 0; page < maxPages; page += 1) {
          const outcome = await step.run(`reconcile-page-${page}`, async () =>
            withDatabaseErrorTranslation(() =>
              dependencies.reconciliationService.reconcileOnePage({
                runToken: claim.runToken,
                now: now(),
              }),
            ).catch(classifyError),
          );
          if (outcome.outcome === 'lease_lost') {
            leaseLost = true;
            break;
          }
          if (outcome.outcome === 'no_window') break;
        }
      }
      if (!leaseLost) {
        await step.run('expire-pending-invitations', () =>
          withDatabaseErrorTranslation(() =>
            dependencies.invitationExpiryService.expireBatch({
              now: now(),
              limit: invitationExpiryBatchSize,
            }),
          ),
        );
      }
      const status = leaseLost
        ? ('lease_lost' as const)
        : ('completed' as const);
      await step.run('release-reconciliation', () =>
        withDatabaseErrorTranslation(() =>
          dependencies.reconciliationService.releaseRun({
            runToken: claim.runToken,
            now: now(),
          }),
        ),
      );
      await step.run('check-in', () => {
        telemetry.checkIn(AUTH_EVENTS_RECONCILIATION, checkInId);
      });
      return { status };
    },
  );
}
