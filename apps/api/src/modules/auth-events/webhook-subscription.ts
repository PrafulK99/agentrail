import { AUTH_EMAIL_EVENT_TYPES } from '../../ports/auth-email.js';
import type { AuthWebhookEndpoint } from '../../ports/auth-webhook-endpoints.js';
import { EXTERNAL_AUTH_EVENT_TYPES } from '../../ports/external-auth.js';
import type { AuthEmailSender } from '../../plugins/config.js';

import { WORKOS_WEBHOOK_PATH } from './schema.js';

/**
 * The events WorkOS must send the API: every account change it keeps in step
 * with, and, where the API emails WorkOS's codes and links
 * (`AUTH_EMAIL_SENDER=customerio`), each one WorkOS issues. WorkOS sends only
 * what the endpoint subscribes to, and that subscription is a WorkOS setting
 * no stack holds; a code event it lacks is emailed by nobody once WorkOS's
 * own emails are off, and nothing else notices.
 */
export function requiredWebhookEvents(
  authEmailSender: AuthEmailSender,
): readonly string[] {
  return authEmailSender === 'customerio'
    ? [...EXTERNAL_AUTH_EVENT_TYPES, ...AUTH_EMAIL_EVENT_TYPES]
    : EXTERNAL_AUTH_EVENT_TYPES;
}

export type WebhookSubscriptionCheck =
  | {
      readonly kind: 'complete';
      readonly url: string;
      readonly required: number;
    }
  | { readonly kind: 'no_endpoint'; readonly url: string }
  | { readonly kind: 'disabled'; readonly url: string }
  | {
      readonly kind: 'missing';
      readonly url: string;
      readonly events: readonly string[];
    };

/**
 * Finds the endpoint that posts to this API's webhook route and checks it is
 * on and carries every event the API needs.
 */
export function checkWebhookSubscription(input: {
  apiUrl: string;
  authEmailSender: AuthEmailSender;
  endpoints: readonly AuthWebhookEndpoint[];
}): WebhookSubscriptionCheck {
  const url = new URL(WORKOS_WEBHOOK_PATH, input.apiUrl).href;
  const endpoint = input.endpoints.find(
    (candidate) => new URL(candidate.url).href === url,
  );
  if (!endpoint) return { kind: 'no_endpoint', url };
  if (!endpoint.enabled) return { kind: 'disabled', url };
  const required = requiredWebhookEvents(input.authEmailSender);
  const missing = required.filter((event) => !endpoint.events.includes(event));
  return missing.length > 0
    ? { kind: 'missing', url, events: missing }
    : { kind: 'complete', url, required: required.length };
}
