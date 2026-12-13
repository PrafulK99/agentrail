import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  GITHUB_PR_STATE,
  githubPrStateDataSchema,
} from '../../../modules/integrations/index.js';
import type { SdkSetupPullRequestTracking } from '../../../modules/sdk-setup/index.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * `sdk-setup-pr-webhook`:
 * GitHub said a pull request was closed, merged or reopened, and the
 * attempts tracking it in the scope the receiver resolved take its state,
 * matched by GitHub's repository id and the pull request's number. One that
 * Agentrail does not track changes nothing. It runs whether or not setup is
 * available, so pull requests that exist stay true after a rollback. Applying a state is one conditional update, so a repeat is harmless.
 */
export function createSdkSetupPullRequestWebhookFunction(
  inngest: Inngest,
  tracking: SdkSetupPullRequestTracking,
) {
  return inngest.createFunction(
    {
      id: 'sdk-setup-pr-webhook',
      retries: 4,
      triggers: [{ event: GITHUB_PR_STATE }],
    },
    async ({ event, step }) => {
      const parsed = githubPrStateDataSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'GitHub pull request state event contract failed',
          { cause: parsed.error },
        );
      const notice = parsed.data;
      const updated = await step.run('apply-state', () =>
        withDatabaseErrorTranslation(() => tracking.applyNotice(notice)),
      );
      return { updated };
    },
  );
}
