import { describe, expect, it } from 'vitest';

import { readCredentialGatewayConfig } from '../src/config.js';

/**
 * What the gateway says when its configuration stops it starting.
 *
 * The message is the whole interface: it reaches stderr and nothing else, and
 * an operator reads it to find which variable to set and what is wrong with
 * it. Each case was a real message that named the wrong fault -- a key with a
 * trailing carriage return was "missing or too short", and an empty one was
 * named twice.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const control = { AGENTRAIL_CONTROL_URL: 'http://127.0.0.1:3001' };

function refusal(environment: Record<string, string>): string | undefined {
  try {
    readCredentialGatewayConfig(environment);
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
}

describe('reading the gateway configuration', () => {
  it('names each key once, with the rule it failed', () => {
    expect(refusal({})).toBe(
      'the credential gateway cannot start: AGENTRAIL_RUN_TOKEN_SECRET is not set; AGENTRAIL_CONTROL_URL is not set',
    );
    expect(
      refusal({ ...control, AGENTRAIL_RUN_TOKEN_SECRET: 'too-short' }),
    ).toBe(
      'the credential gateway cannot start: AGENTRAIL_RUN_TOKEN_SECRET must be at least 32 characters',
    );
    expect(
      refusal({
        ...control,
        AGENTRAIL_RUN_TOKEN_SECRET: secret,
        ANTHROPIC_API_KEY: 'sk-ant-an-ordinary-looking-key\r',
      }),
    ).toBe(
      'the credential gateway cannot start: ANTHROPIC_API_KEY must not contain a newline or a control character',
    );
    // An empty key fails its length and its pattern both, and is one fault.
    expect(refusal({ ...control, AZURE_OPENAI_API_KEY: '' })).toBe(
      'the credential gateway cannot start: AGENTRAIL_RUN_TOKEN_SECRET is not set; AZURE_OPENAI_API_KEY is set but empty',
    );
  });

  it('refuses dev and prod without where to report and the release, and starts locally without them', () => {
    // Fails if someone lets a deployed gateway start without them -- its
    // failures would reach nobody -- or requires them on a developer machine.
    for (const environment of ['dev', 'prod'])
      expect(
        refusal({
          ...control,
          AGENTRAIL_RUN_TOKEN_SECRET: secret,
          AGENTRAIL_ENVIRONMENT: environment,
        }),
      ).toBe(
        `the credential gateway cannot start: AGENTRAIL_SENTRY_DSN is not set, and ${environment} reports its failures; GIT_COMMIT_SHA is not set, and ${environment} reports its failures`,
      );
    expect(
      refusal({ ...control, AGENTRAIL_RUN_TOKEN_SECRET: secret }),
    ).toBeUndefined();
  });

  it('refuses the published secret unless the environment says local or test', () => {
    // Measured before the fix: with AGENTRAIL_ENVIRONMENT=prod, a token forged
    // with this value by anyone with the repository was admitted. An unset
    // environment is refused too: it reads as `local` everywhere else, and a
    // deployment that forgot to name itself is the likeliest one to hit this.
    const published = 'argus-local-development-run-token-secret';

    const prod = {
      AGENTRAIL_ENVIRONMENT: 'prod',
      AGENTRAIL_SENTRY_DSN: 'https://public@sentry.invalid/1',
      GIT_COMMIT_SHA: 'a-commit',
    };
    for (const environment of [{}, prod]) {
      expect(
        refusal({
          ...control,
          AGENTRAIL_RUN_TOKEN_SECRET: published,
          ...environment,
        }),
      ).toBe(
        'the credential gateway cannot start: AGENTRAIL_RUN_TOKEN_SECRET must not be the published development value unless AGENTRAIL_ENVIRONMENT is local or test',
      );
    }
    for (const environment of ['local', 'test']) {
      expect(
        refusal({
          ...control,
          AGENTRAIL_RUN_TOKEN_SECRET: published,
          AGENTRAIL_ENVIRONMENT: environment,
        }),
      ).toBeUndefined();
    }
  });

  it('listens on loopback unless it is told otherwise', () => {
    // It holds the provider keys, and a developer machine has no reason to
    // offer them to its network. A deployment sets 0.0.0.0 itself.
    expect(
      readCredentialGatewayConfig({
        ...control,
        AGENTRAIL_RUN_TOKEN_SECRET: secret,
      }).AGENTRAIL_GATEWAY_HOST,
    ).toBe('127.0.0.1');
  });
});
