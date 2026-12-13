import { expect, it } from 'vitest';

import { hasAgentReadinessCredentialQuery } from '../src/index.js';

it.each([
  'access_token',
  'api-key',
  'clientSecret',
  'client_secret',
  'client-secret',
  'client_assertion',
  'oauth_token',
  'oauth_signature',
  'sig',
  'signature',
  'token',
  'key',
  'X-Amz-Credential',
  'X-Goog-Signature',
  '%61pi_key',
])('treats query key %s as a credential', (key) => {
  expect(
    hasAgentReadinessCredentialQuery(
      new URL(`https://example.com/?${key}=fixture-secret`),
    ),
  ).toBe(true);
});
it.each(['cursor', 'page', 'page_token', 'continuationToken'])(
  'keeps meaningful %s query values',
  (key) => {
    expect(
      hasAgentReadinessCredentialQuery(
        new URL(`https://example.com/?${key}=variant-2`),
      ),
    ).toBe(false);
  },
);
