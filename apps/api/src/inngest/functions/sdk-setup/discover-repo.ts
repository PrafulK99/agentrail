import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  SDK_SETUP_DISCOVER,
  sdkSetupDiscoverDataSchema,
  type DiscoveryProblem,
  type SdkSetupDiscovery,
} from '../../../modules/sdk-setup/index.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * `sdk-setup-discover-repo`: finds
 * one plan repository's services. One run at a time per plan repository,
 * and only the run of the ask the row holds may begin, write or end it, so
 * a tick and a Scan again never interleave; idempotent on (plan
 * repository, head commit): a default branch still at the commit already
 * read ends `discovered` with its services as they were. Every GitHub read
 * happens in one step with no transaction open, and what it found is
 * written in one short transaction after. A rate limit or a GitHub that
 * does not answer throws out of its step for Inngest to retry; past the
 * retries the discovery ends `github_unavailable`, its services kept, so a
 * scan never stays running. Any other cause that ends the run (a database
 * that does not answer, the Brand Vault's reader, a bug of ours) ends it
 * `could_not_finish` instead: an ending of ours is never given GitHub's
 * cause. The failed-job reporter has already sent that error to Sentry.
 */

/** GitHub's failures a retry may fix: past the retries, GitHub did not answer. */
const GITHUB_RETRIABLE = new Set([
  'IntegrationReadUnavailableError',
  'GithubRateLimitedError',
]);
export function createSdkSetupDiscoverFunction(
  inngest: Inngest,
  discovery: SdkSetupDiscovery,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'sdk-setup-discover-repo',
      retries: 4,
      // A plan repository's runs queue, one step at a time; none cancels
      // another. The ask the row holds decides which run counts: a run of
      // an older ask, or a second run of one ask (a replay), begins nothing
      // and ends `superseded`. Inngest's `singleton` cancel would go by
      // arrival order instead, and an older ask's event that arrived late
      // would cancel the run that counts, leaving the row `running`.
      concurrency: [{ limit: 1, key: 'event.data.planRepositoryId' }],
      triggers: [{ event: SDK_SETUP_DISCOVER }],
      onFailure: async ({ event, error, step }) => {
        const original = event.data.event as { data: unknown };
        const parsed = sdkSetupDiscoverDataSchema.safeParse(original.data);
        if (!parsed.success) return { kind: 'unreadable_event' };
        const data = parsed.data;
        const failure = GITHUB_RETRIABLE.has(error.name)
          ? 'github_unavailable'
          : 'could_not_finish';
        if (failure === 'could_not_finish')
          inngest.logger.error(
            { err: error, planRepositoryId: data.planRepositoryId },
            'SDK setup discovery could not finish',
          );
        // Only the failed run's own row: a Scan again since owns it otherwise.
        const failedRun = event.data.run_id;
        const ended = await step.run('give-up', () =>
          withDatabaseErrorTranslation(() =>
            discovery.giveUp(data, failure, failedRun),
          ),
        );
        return { kind: ended ? failure : 'moved_on' };
      },
    },
    async ({ event, step, runId }) => {
      const parsed = sdkSetupDiscoverDataSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'SDK setup discovery event contract failed',
          { cause: parsed.error },
        );
      const data = parsed.data;
      const begun = await step.run('begin', () =>
        withDatabaseErrorTranslation(() => discovery.begin(data, runId)),
      );
      if (begun.kind === 'skipped')
        return { kind: 'skipped', reason: begun.reason };
      const read = await step.run('read-repository', () =>
        discovery.read(data, begun.target, (problem: DiscoveryProblem) => {
          const context = { planRepositoryId: data.planRepositoryId };
          if (problem.level === 'warn') {
            inngest.logger.warn(
              { err: problem.error, ...context },
              'SDK setup discovery read less than the whole repository',
            );
            return;
          }
          inngest.logger.error(
            { err: problem.error, ...context },
            'SDK setup discovery failed',
          );
          reportException(telemetry, problem.error);
        }),
      );
      const recorded = await step.run('record', () =>
        withDatabaseErrorTranslation(() => discovery.record(data, read, runId)),
      );
      return { kind: read.kind, recorded };
    },
  );
}
