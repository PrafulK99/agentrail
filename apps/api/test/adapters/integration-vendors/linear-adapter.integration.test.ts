import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import { createLinearIntegration } from '../../../src/adapters/integration-vendors/linear.js';
import {
  capturedAnswer,
  closeVendorServers,
  serveVendorAnswers,
} from '../../support/vendor-answers.js';

/**
 * The Linear adapter replaying Linear's own deliveries, captured on the local
 * stack and sanitised (`fixtures/linear/README.md`). The captured signature
 * was made with the real secret, so each body is signed again here with a
 * test secret, exactly as Linear signs: HMAC-SHA256 of the raw body, hex.
 * Normal CI never calls Linear.
 */

const SECRET = 'linear-webhook-secret';

interface CapturedDelivery {
  readonly headers: Record<string, string>;
  readonly body: { readonly webhookTimestamp: number } & Record<
    string,
    unknown
  >;
}

function captured(name: string): CapturedDelivery {
  return JSON.parse(
    readFileSync(
      new URL(`../../fixtures/linear/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as CapturedDelivery;
}

function linear(apiBaseUrl?: string) {
  return createLinearIntegration({
    clientId: 'linear-client-id',
    clientSecret: 'linear-client-secret',
    webhookSecret: SECRET,
    requestTimeoutMs: 5_000,
    ...(apiBaseUrl === undefined ? {} : { apiBaseUrl }),
  });
}

afterEach(closeVendorServers);

function delivered(
  delivery: CapturedDelivery,
  options: { secret?: string; receivedAfterMs?: number } = {},
) {
  const body = Buffer.from(JSON.stringify(delivery.body));
  return {
    body,
    headers: {
      ...delivery.headers,
      'linear-signature': createHmac('sha256', options.secret ?? SECRET)
        .update(body)
        .digest('hex'),
    },
    now: new Date(
      delivery.body.webhookTimestamp + (options.receivedAfterMs ?? 1_000),
    ),
  };
}

describe('Linear webhooks', () => {
  it('reads the app being revoked as a notice for the Linear workspace, named by its delivery', () => {
    const revoked = captured('oauth-app-revoked');

    expect(linear().verifyWebhook(delivered(revoked))).toEqual({
      kind: 'notice',
      deliveryId:
        '00000000-0000-4000-8000-000000000002:2026-10-26T02:28:21.506Z',
      externalId: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('ignores an issue changing in the connected workspace', () => {
    expect(linear().verifyWebhook(delivered(captured('issue-update')))).toEqual(
      { kind: 'ignored' },
    );
  });

  it('refuses a delivery signed with another secret', () => {
    expect(
      linear().verifyWebhook(
        delivered(captured('oauth-app-revoked'), { secret: 'another-secret' }),
      ),
    ).toEqual({ kind: 'invalid' });
  });

  it('refuses a delivery received more than a minute after Linear sent it', () => {
    expect(
      linear().verifyWebhook(
        delivered(captured('oauth-app-revoked'), { receivedAfterMs: 61_000 }),
      ),
    ).toEqual({ kind: 'invalid' });
  });
});

describe('Connecting Linear', () => {
  it('exchanges the code, then reads the workspace with the token it got', async () => {
    const { baseUrl, received } = await serveVendorAnswers({
      'POST /oauth/token': capturedAnswer('linear', 'token-exchange'),
      'POST /graphql': capturedAnswer('linear', 'organization'),
    });
    const before = Date.now();

    const outcome = await linear(baseUrl).completeConnect({
      code: 'linear-code',
      redirectUri: 'http://localhost:3000/integrations/callback/linear',
    });

    expect(outcome).toEqual({
      kind: 'connected',
      externalId: 'synthetic-id-5',
      externalName: 'synthetic-name-6',
      paused: false,
      credentials: {
        accessToken: 'synthetic-access-token',
        refreshToken: 'synthetic-refresh-token',
        accessTokenExpiresAt: expect.any(Date) as Date,
      },
    });
    // Linear's `expires_in` is seconds: 86399, a day less a second.
    const expiresAt =
      outcome.kind === 'connected'
        ? outcome.credentials.accessTokenExpiresAt?.getTime()
        : undefined;
    expect(expiresAt).toBeGreaterThanOrEqual(before + 86_399_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 86_399_000);
    expect(received[1]?.headers.authorization).toBe(
      'Bearer synthetic-access-token',
    );
  });
});
