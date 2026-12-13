import { describe, expect, it } from 'vitest';

import { checkWebhookSubscription } from '../../src/modules/auth-events/webhook-subscription.js';
import { AUTH_EMAIL_EVENT_TYPES } from '../../src/ports/auth-email.js';
import { EXTERNAL_AUTH_EVENT_TYPES } from '../../src/ports/external-auth.js';

const apiUrl = 'https://api.example.com';
const ownUrl = 'https://api.example.com/webhooks/workos';
const syncEvents = [...EXTERNAL_AUTH_EVENT_TYPES];
const codeEvents = [...AUTH_EMAIL_EVENT_TYPES];

describe('checkWebhookSubscription', () => {
  // Fails if someone stops requiring the code events where the API emails
  // WorkOS's codes (2026-11-17: every prod code went unsent), requires them
  // where WorkOS emails its own (a second email per code), drops an account
  // event the API projects, accepts a disabled endpoint, or takes another
  // URL's endpoint for this API's.
  it.each([
    {
      name: 'the API emails codes and the webhook lacks the code events',
      authEmailSender: 'customerio' as const,
      endpoints: [{ url: ownUrl, enabled: true, events: syncEvents }],
      expected: { kind: 'missing', url: ownUrl, events: codeEvents },
    },
    {
      name: 'the API emails codes and the webhook carries everything',
      authEmailSender: 'customerio' as const,
      endpoints: [
        {
          url: ownUrl,
          enabled: true,
          events: [...syncEvents, ...codeEvents, 'waitlist_user.created'],
        },
      ],
      expected: {
        kind: 'complete',
        url: ownUrl,
        required: syncEvents.length + codeEvents.length,
      },
    },
    {
      name: 'WorkOS emails its own codes and the webhook lacks the code events',
      authEmailSender: 'workos' as const,
      endpoints: [{ url: ownUrl, enabled: true, events: syncEvents }],
      expected: { kind: 'complete', url: ownUrl, required: syncEvents.length },
    },
    {
      name: 'the webhook lacks an account event',
      authEmailSender: 'workos' as const,
      endpoints: [
        {
          url: ownUrl,
          enabled: true,
          events: syncEvents.filter((event) => event !== 'session.created'),
        },
      ],
      expected: { kind: 'missing', url: ownUrl, events: ['session.created'] },
    },
    {
      name: 'the webhook is disabled',
      authEmailSender: 'customerio' as const,
      endpoints: [
        { url: ownUrl, enabled: false, events: [...syncEvents, ...codeEvents] },
      ],
      expected: { kind: 'disabled', url: ownUrl },
    },
    {
      name: 'only another API has a webhook',
      authEmailSender: 'customerio' as const,
      endpoints: [
        {
          url: 'https://api-other.example.com/webhooks/workos',
          enabled: true,
          events: [...syncEvents, ...codeEvents],
        },
      ],
      expected: { kind: 'no_endpoint', url: ownUrl },
    },
  ])('$name', ({ authEmailSender, endpoints, expected }) => {
    expect(
      checkWebhookSubscription({ apiUrl, authEmailSender, endpoints }),
    ).toEqual(expected);
  });
});
