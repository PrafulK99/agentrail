import { describe, expect, it } from 'vitest';

import { providerEnvironmentFor } from '../../src/modules/simulations/provider-credentials.js';

/**
 * What a container is started with, per provider.
 *
 * Deterministic policy over its arguments, so it is tested directly rather
 * than through a container. The OpenAI branch had no coverage at all, and
 * dropping its `/v1` was invisible: every Codex run would then address the
 * gateway at `/r/<token>` and append `/responses` itself, the gateway would
 * forward `/responses` to the provider, and half the agent catalogue would
 * fail at a 404 nobody could attribute.
 */

const gatewayBaseUrl = 'http://gateway.test:3002';
const token = 'sk-argus-a-run-token.and-its-signature';

describe('the environment a provider expects', () => {
  // Anthropic's clients take the host and append `/v1` themselves; that shape
  // is asserted through the real claim in
  // simulation-execution.integration.test.ts. OpenAI's take a base that
  // already includes it.
  it('names both variables and the exact URL for openai', () => {
    expect(
      providerEnvironmentFor({ provider: 'openai', gatewayBaseUrl, token }),
    ).toStrictEqual({
      OPENAI_API_KEY: token,
      OPENAI_BASE_URL: `${gatewayBaseUrl}/r/${token}/v1`,
    });
  });

  it('strips a trailing slash, whoever configured one', () => {
    // `//r/<token>` is not the mount the gateway parses. It answers 404 as an
    // unmounted path, which reads like a misconfigured base URL rather than
    // the refusal it is -- and it would be every call in the deployment.
    expect(
      providerEnvironmentFor({
        provider: 'anthropic',
        gatewayBaseUrl: 'http://gateway.test:3002//',
        token,
      }),
    ).toStrictEqual({
      ANTHROPIC_API_KEY: token,
      ANTHROPIC_BASE_URL: `http://gateway.test:3002/r/${token}`,
    });
  });

  // Fails if someone drops `none`, so the do-nothing agent cannot launch, or
  // hands its container the run token, so a run that calls no model reaches
  // the gateway (runtime LLD 13.2).
  it('gives the do-nothing agent no variable at all', () => {
    expect(
      providerEnvironmentFor({ provider: 'none', gatewayBaseUrl, token }),
    ).toStrictEqual({});
  });
});
