import { describe, expect, it } from 'vitest';

import type { CredentialGatewayConfig } from '../src/config.js';
import { createProviderCredentials } from '../src/credentials/provider-credential.js';

/**
 * Which key comes back for which provider.
 *
 * Swapping the keys would disclose one provider's credential to the other
 * and cause requests for both providers to fail.
 *
 * The control plane's half of this pair is covered by
 * `simulation-provider-environment.test.ts`. This is the other half, which
 * could be swapped with every one of the gateway's tests still green.
 */

const config = (over: Partial<CredentialGatewayConfig> = {}) =>
  ({
    AGENTRAIL_GATEWAY_PORT: 3002,
    AGENTRAIL_GATEWAY_HOST: '127.0.0.1',
    AGENTRAIL_RUN_TOKEN_SECRET: 'a-secret-long-enough-for-an-hmac-0123456789',
    AGENTRAIL_CONTROL_URL: 'http://127.0.0.1:3001',
    AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS: 30_000,
    AGENTRAIL_SHUTDOWN_SECONDS: 30,
    AGENTRAIL_ENVIRONMENT: 'test',
    AGENTRAIL_LOG_LEVEL: 'silent',
    ...over,
  }) satisfies CredentialGatewayConfig;

describe('resolving a provider key', () => {
  it('gives each provider its own key and not the other', () => {
    const credentials = createProviderCredentials(
      config({
        ANTHROPIC_API_KEY: 'the-anthropic-one',
        AZURE_OPENAI_BASE_URL: 'https://agentrail.openai.azure.test/openai/v1/',
        AZURE_OPENAI_API_KEY: 'the-openai-one',
      }),
    );

    expect(credentials.forProvider('anthropic')).toBe('the-anthropic-one');
    expect(credentials.forProvider('openai')).toBe('the-openai-one');
  });
});
