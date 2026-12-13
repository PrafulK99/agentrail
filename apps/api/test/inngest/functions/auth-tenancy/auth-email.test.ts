import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type { DatabaseRuntime } from '@agentrail/db';

import { createAuthEmailFunction } from '../../../../src/inngest/functions/auth-tenancy/auth-email.js';
import { createAuthTenantFunctions } from '../../../../src/inngest/functions/index.js';
import { createAuthEmailService } from '../../../../src/modules/auth-emails/service.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import type {
  AuthEmailEventType,
  IssuedAuthEmail,
} from '../../../../src/ports/auth-email.js';
import type { Email } from '../../../../src/ports/email-sender.js';
import { createExternalAuthStub } from '../../../support/external-auth.js';

/**
 * The function that emails each code or link WorkOS issues, whether the
 * person asked in the web app or on WorkOS's own sign-in page (an MCP host
 * connecting, `agentrail login`). WorkOS and Customer.io are fakes.
 */

const NOW = new Date('2026-11-16T06:18:50.000Z');
// WorkOS issued it three seconds before the function ran, for ten minutes.
const EXPIRES = new Date('2026-11-16T06:28:47.000Z');
const ISSUED_ID = 'magic_auth_01M7CBAQZXE08AJNFXGM64XAWP';

const SIGN_IN_CODE: IssuedAuthEmail = {
  kind: 'sign_in_code',
  email: 'person@example.test',
  code: '482913',
  expiresAt: EXPIRES,
};

const inngest = () =>
  new Inngest({ id: 'auth-email-test', logger: pino({ enabled: false }) });

function engine(
  eventType: AuthEmailEventType,
  issued: IssuedAuthEmail,
  options: { withKey: boolean } = { withKey: true },
) {
  const sent: Email[] = [];
  const read: Array<{ eventType: string; issuedId: string }> = [];
  const service = createAuthEmailService({
    issued: {
      readIssuedAuthEmail: (request) => {
        read.push(request);
        return Promise.resolve(issued);
      },
    },
    emailSender: {
      send: (email) => {
        sent.push(email);
        return Promise.resolve();
      },
    },
    now: () => NOW,
  });
  const test = new InngestTestEngine({
    function: createAuthEmailFunction(
      inngest(),
      options.withKey ? service : undefined,
    ),
    events: [
      {
        name: 'auth-emails/email.issued',
        data: {
          schemaVersion: 1 as const,
          eventType,
          issuedId: ISSUED_ID,
          externalEventId: 'event_01M7CBAR02KHV3X4DENXRZF72D',
        },
      },
    ],
  });
  return { test, sent, read };
}

describe('auth email function', () => {
  // Fails if someone maps an event to the wrong template or data, stops
  // reading the code from the object the event names, or drops `sensitive`.
  it.each<[AuthEmailEventType, IssuedAuthEmail, Email]>([
    [
      'magic_auth.created',
      SIGN_IN_CODE,
      {
        template: 'auth_sign_in_code',
        to: 'person@example.test',
        data: { code: '482913', expires_in_minutes: 10 },
        sensitive: true,
      },
    ],
    [
      'email_verification.created',
      { ...SIGN_IN_CODE, kind: 'email_verification', code: '120044' },
      {
        template: 'auth_email_verification',
        to: 'person@example.test',
        data: { code: '120044', expires_in_minutes: 10 },
        sensitive: true,
      },
    ],
    [
      'password_reset.created',
      {
        kind: 'password_reset',
        email: 'person@example.test',
        resetUrl: 'https://app.agentrail.co/reset-password/open?token=t',
        expiresAt: EXPIRES,
      },
      {
        template: 'auth_password_reset',
        to: 'person@example.test',
        data: {
          reset_url: 'https://app.agentrail.co/reset-password/open?token=t',
          expires_in_minutes: 10,
        },
        sensitive: true,
      },
    ],
  ])(
    'emails what WorkOS issued for %s with its own template',
    async (eventType, issued, expected) => {
      const { test, sent, read } = engine(eventType, issued);

      const result = await test.execute();

      expect(result.error).toBeUndefined();
      expect(read).toEqual([{ eventType, issuedId: ISSUED_ID }]);
      expect(sent).toEqual([expected]);
      // Fails if someone returns the email from the step: Inngest keeps a
      // step's result in the run's history.
      expect(JSON.stringify(result)).not.toContain(
        'code' in issued ? issued.code : issued.resetUrl,
      );
    },
  );

  // Fails if someone sends a code that expired, or lets the run retry it
  // instead of stopping and reporting that the person never got one.
  it('sends nothing and stops without a retry when the code expired before it could go out', async () => {
    const { test, sent } = engine('magic_auth.created', {
      ...SIGN_IN_CODE,
      expiresAt: new Date('2026-11-16T06:18:49.000Z'),
    });

    const { step, error } = await test.executeStep('send-auth-email');

    expect(sent).toEqual([]);
    expect(step.op).toBe('StepFailed');
    expect(error).toMatchObject({ name: 'AuthEmailExpiredError' });
  });

  // Fails if someone lets a missing Customer.io key retry, or fail without
  // naming the key.
  it('stops without a retry when no Customer.io key is set, naming the key', async () => {
    const { test } = engine('magic_auth.created', SIGN_IN_CODE, {
      withKey: false,
    });

    const { step, error } = await test.executeStep('send-auth-email');

    expect(step.op).toBe('StepFailed');
    expect(error).toMatchObject({
      name: 'EmailSenderNotConfiguredError',
      message: expect.stringContaining('CUSTOMERIO_APP_API_KEY') as string,
    });
  });

  // Fails if someone drops the function where the API emails codes: the
  // webhook would still answer WorkOS, and nobody would get a code.
  it('is registered with the auth-tenant functions wherever the API emails codes', () => {
    const ids = (emailsCodes: boolean) =>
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
        ...(emailsCodes
          ? {
              authEmails: {
                issued: {
                  readIssuedAuthEmail: () =>
                    Promise.reject(new Error('not used')),
                },
                emailSender: undefined,
              },
            }
          : {}),
      }).map((fn) => (fn as unknown as { opts: { id: string } }).opts.id);

    expect(ids(true)).toContain('auth-email');
    expect(ids(false)).not.toContain('auth-email');
  });
});
