import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { EventContractError } from '../../event-contract-error.js';
import type { SetupEmailService } from '../../../modules/onboarding/index.js';
import {
  SETUP_FINISHED,
  onboardingStageRequestedSchema,
} from '../../../modules/onboarding/stage-events.js';

/**
 * Emails every active Admin once generation finishes for a research run a
 * person started.
 * The recipients are read when it runs, so an Admin added during the
 * background chain is included and one removed is not. Sent whether or not
 * someone has already dismissed the in-app notice.
 */
export function createOnboardingSetupEmailFunction(
  inngest: Inngest,
  services: { readonly email: SetupEmailService },
) {
  return inngest.createFunction(
    {
      id: 'onboarding-setup-email',
      retries: 4,
      triggers: [{ event: SETUP_FINISHED }],
    },
    async ({ event, step }) => {
      const parsed = onboardingStageRequestedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('Onboarding setup email contract failed', {
          cause: parsed.error,
        });
      const scope = {
        orgId: parsed.data.orgId,
        workspaceId: parsed.data.workspaceId,
      };
      const recipients = await step.run('read-recipients', () =>
        withDatabaseErrorTranslation(() =>
          services.email.readRecipients(scope),
        ),
      );
      if (recipients.kind === 'gone') return;
      await step.run('send', () => services.email.send(recipients));
    },
  );
}
