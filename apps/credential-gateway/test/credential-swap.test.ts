import { describe, expect, it } from 'vitest';

import { readCredentialGatewayConfig } from '../src/config.js';
import { createProviderCredentials } from '../src/credentials/provider-credential.js';
import { swapCredential } from '../src/forwarding/credential-swap.js';
import { createProviderEndpoints } from '../src/forwarding/provider-endpoint.js';

/**
 * The swap this service exists to perform. Both transports do exactly this,
 * which is why it is one function and why it is worth testing on its own.
 */

const endpoints = createProviderEndpoints({
  AZURE_OPENAI_BASE_URL: 'https://agentrail.openai.azure.test/openai/v1/',
  AZURE_OPENAI_API_KEY: 'example-azure-key',
});

const endpointFor = (provider: string) => {
  const endpoint = endpoints(provider);
  if (endpoint === undefined) throw new Error(`no endpoint for ${provider}`);
  return endpoint;
};

describe('swapping a run token for a real key', () => {
  it('puts the key where its own provider reads it, and only there', () => {
    // Anthropic reads `x-api-key`; Azure OpenAI reads `api-key`. A
    // credential header this provider does not read is removed rather than
    // forwarded: a container controls its own headers, and a run token in a
    // provider's logs is a token in somebody else's logs. Everything else --
    // `accept` selects server-sent events -- goes through as the agent sent it.
    expect(
      swapCredential({
        headers: {
          'x-api-key': 'sk-argus-token',
          authorization: 'Bearer something-a-container-chose',
          accept: 'text/event-stream',
        },
        endpoint: endpointFor('anthropic'),
        credential: 'the-real-anthropic-key',
      }),
    ).toStrictEqual({
      'x-api-key': 'the-real-anthropic-key',
      accept: 'text/event-stream',
      host: 'api.anthropic.com',
    });

    expect(
      swapCredential({
        headers: { authorization: 'Bearer sk-argus-token' },
        endpoint: endpointFor('openai'),
        credential: 'the-real-azure-key',
      }),
    ).toStrictEqual({
      'api-key': 'the-real-azure-key',
      host: 'agentrail.openai.azure.test',
    });
  });

  // Fails if someone swaps credentials without removing the internal ALB's
  // headers. The provider would see the runner's address and trace ID.
  it('keeps internal ALB headers off the provider request', () => {
    expect(
      swapCredential({
        headers: {
          'x-amzn-trace-id': 'Root=example',
          'x-forwarded-for': '192.0.2.10',
          'x-forwarded-port': '3002',
          'x-forwarded-proto': 'http',
        },
        endpoint: endpointFor('anthropic'),
        credential: 'the-real-anthropic-key',
      }),
    ).toStrictEqual({
      'x-api-key': 'the-real-anthropic-key',
      host: 'api.anthropic.com',
    });
  });

  // Fails if someone reads OpenAI's endpoint from anywhere but the Azure
  // resource, or keeps OpenAI's own API as a fallback: without the resource,
  // an OpenAI run must be refused, never sent to api.openai.com.
  it("answers OpenAI's models at the Azure resource, and nowhere without one", () => {
    expect(endpointFor('openai')).toMatchObject({
      host: 'agentrail.openai.azure.test',
      pathPrefix: '/openai',
    });
    expect(createProviderEndpoints({})('openai')).toBeUndefined();
  });

  // Fails if the gateway discards a configured OpenAI key or sends it to
  // Azure. The Azure resource keeps its own key when both are configured.
  it.each([
    {
      azure: {},
      expected: {
        host: 'api.openai.com',
        authorization: 'Bearer example-openai-key',
      },
    },
    {
      azure: {
        AZURE_OPENAI_BASE_URL: 'https://agentrail.openai.azure.test/openai/v1/',
        AZURE_OPENAI_API_KEY: 'example-azure-key',
      },
      expected: {
        host: 'agentrail.openai.azure.test',
        'api-key': 'example-azure-key',
      },
    },
  ])(
    'pairs the configured OpenAI endpoint with its own key ($expected.host)',
    ({ azure, expected }) => {
      const config = readCredentialGatewayConfig({
        AGENTRAIL_CONTROL_URL: 'http://localhost:3001',
        AGENTRAIL_RUN_TOKEN_SECRET:
          'a-shared-secret-between-the-control-plane-and-the-gateway',
        OPENAI_API_KEY: 'example-openai-key',
        ...azure,
      });
      const endpoint = createProviderEndpoints(config)('openai');
      const credential =
        createProviderCredentials(config).forProvider('openai');
      expect(endpoint?.host).toBe(expected.host);
      if (endpoint === undefined || credential === undefined)
        throw new Error('Missing OpenAI configuration');
      expect(
        swapCredential({
          headers: { authorization: 'Bearer example-run-token' },
          endpoint,
          credential,
        }),
      ).toEqual(expected);
    },
  );

  // Fails if someone lets half of the deployment's Azure resource take
  // OpenAI's runs: its address alone would send OPENAI_API_KEY to Azure's
  // host, and its key alone would be ignored without a word.
  it.each([
    [
      'AZURE_OPENAI_API_KEY',
      {
        AZURE_OPENAI_BASE_URL: 'https://agentrail.openai.azure.test/openai/v1/',
      },
    ],
    ['AZURE_OPENAI_BASE_URL', { AZURE_OPENAI_API_KEY: 'example-azure-key' }],
  ] as const)(
    'refuses to start without %s beside the other',
    (missing, azure) => {
      const config = readCredentialGatewayConfig({
        AGENTRAIL_CONTROL_URL: 'http://localhost:3001',
        AGENTRAIL_RUN_TOKEN_SECRET:
          'a-shared-secret-between-the-control-plane-and-the-gateway',
        OPENAI_API_KEY: 'example-openai-key',
        ...azure,
      });
      expect(() => createProviderEndpoints(config)).toThrow(missing);
      expect(() => createProviderCredentials(config)).toThrow(missing);
    },
  );

  // Fails if someone gives Gemini's key the bearer header the OpenAI-shaped
  // providers read: Google's Gemini API reads only `x-goog-api-key`, so every
  // Antigravity call would be refused, and the run token would go on to Google.
  it("puts Gemini's key in x-goog-api-key, with the run token taken off", () => {
    expect(
      swapCredential({
        headers: { 'x-goog-api-key': 'sk-argus-token' },
        endpoint: endpointFor('google'),
        credential: 'the-real-gemini-key',
      }),
    ).toStrictEqual({
      'x-goog-api-key': 'the-real-gemini-key',
      host: 'generativelanguage.googleapis.com',
    });
  });
});
