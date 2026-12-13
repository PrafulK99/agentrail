import type { Inngest } from 'inngest';

import { EventContractError } from '../../event-contract-error.js';

import {
  SIGNUP_CREATED,
  signupCreatedSchema,
} from '../../../modules/identity/signup-events.js';
import type { SignupNoticeSender } from '../../../ports/signup-notice.js';

/**
 * Posts one new sign-up to the team's Slack channel. Registered only where
 * `SIGNUP_SLACK_WEBHOOK_URL` is set, which is also the only place the
 * bootstrap publishes the event.
 *
 * A refusal is a `NonRetriableError`, so Inngest stops at once; anything
 * else is retried. The final failure reaches Sentry through the failed-job
 * reporter, under its own class.
 */
export function createSignupNoticeFunction(
  inngest: Inngest,
  sender: SignupNoticeSender,
) {
  return inngest.createFunction(
    {
      id: 'signup-notice',
      retries: 4,
      triggers: [{ event: SIGNUP_CREATED }],
    },
    async ({ event, step }) => {
      const parsed = signupCreatedSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError('Sign-up notice contract failed', {
          cause: parsed.error,
        });
      }
      const { email } = parsed.data;
      await step.run('post-sign-up', () => sender.send({ email }));
    },
  );
}
