import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type { DatabaseRuntime } from '@agentrail/db';

import { createSignupNoticeFunction } from '../../../../src/inngest/functions/auth-tenancy/signup-notice.js';
import { createAuthTenantFunctions } from '../../../../src/inngest/functions/index.js';
import { signupCreatedEvent } from '../../../../src/modules/identity/signup-events.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import type {
  SignupNotice,
  SignupNoticeSender,
} from '../../../../src/ports/signup-notice.js';
import { createExternalAuthStub } from '../../../support/external-auth.js';

/**
 * The function that posts each new sign-up to the team's Slack channel. The
 * sender is a fake; its own answers are proven by the adapter's test.
 */

const inngest = () =>
  new Inngest({ id: 'signup-notice-test', logger: pino({ enabled: false }) });

function recordingSender(): SignupNoticeSender & { sent: SignupNotice[] } {
  const sent: SignupNotice[] = [];
  return {
    sent,
    send: (notice) => {
      sent.push(notice);
      return Promise.resolve();
    },
  };
}

describe('sign-up notice function', () => {
  // Fails if someone changes the event the bootstrap publishes and not the
  // contract the function reads: every sign-up would end as a contract error.
  it('posts the email of the account the bootstrap published', async () => {
    const sender = recordingSender();
    const { name, id, data } = signupCreatedEvent({
      userId: '7b0f0b8e-6a52-4d8e-9f7a-1c2d3e4f5a6b',
      email: 'person@example.com',
    });

    const { error } = await new InngestTestEngine({
      function: createSignupNoticeFunction(inngest(), sender),
    }).execute({ events: [{ name, id, data }] });

    expect(error).toBeUndefined();
    expect(sender.sent).toEqual([{ email: 'person@example.com' }]);
  });

  // Fails if someone drops the function where sign-ups are posted: the
  // bootstrap would still publish, Inngest would accept it, and nothing would
  // post or fail.
  it('is registered with the auth-tenant functions wherever sign-ups are posted', () => {
    const ids = (postsSignups: boolean) =>
      createAuthTenantFunctions({
        inngest: inngest(),
        database: {} as DatabaseRuntime['db'],
        externalAuth: createExternalAuthStub(),
        mirror: {
          identityMirror: createExternalAuthStub(),
          authEventService: {
            projectEvent: () => Promise.resolve({ result: 'duplicate' }),
          },
        },
        telemetry: createNoopTelemetry(),
        ...(postsSignups ? { signupNotices: recordingSender() } : {}),
      }).map((fn) => (fn as unknown as { opts: { id: string } }).opts.id);

    expect(ids(true)).toContain('signup-notice');
    expect(ids(false)).not.toContain('signup-notice');
  });
});
