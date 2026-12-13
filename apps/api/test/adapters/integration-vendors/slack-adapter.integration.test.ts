import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import { createSlackIntegration } from '../../../src/adapters/integration-vendors/slack.js';
import {
  capturedAnswer,
  closeVendorServers,
  serveVendorAnswers,
} from '../../support/vendor-answers.js';

/**
 * The Slack adapter replaying Slack's own deliveries, captured on the local
 * stack and sanitised (`fixtures/slack/README.md`). The captured signature
 * was made with the real signing secret, so each body is signed again here
 * with a test secret, exactly as Slack signs: `v0=` and the HMAC-SHA256 hex
 * of `v0:<timestamp>:<raw body>`. Normal CI never calls Slack.
 */

const SECRET = 'slack-signing-secret';

interface CapturedDelivery {
  readonly headers: { readonly 'x-slack-request-timestamp': string } & Record<
    string,
    string
  >;
  readonly body: Record<string, unknown>;
}

function captured(name: string): CapturedDelivery {
  return JSON.parse(
    readFileSync(
      new URL(`../../fixtures/slack/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as CapturedDelivery;
}

function slack(apiBaseUrl?: string) {
  return createSlackIntegration({
    clientId: 'slack-client-id',
    clientSecret: 'slack-client-secret',
    signingSecret: SECRET,
    requestTimeoutMs: 5_000,
    ...(apiBaseUrl === undefined ? {} : { apiBaseUrl }),
  });
}

afterEach(closeVendorServers);

function delivered(
  delivery: CapturedDelivery,
  options: { secret?: string; receivedAfterSeconds?: number } = {},
) {
  const body = Buffer.from(JSON.stringify(delivery.body));
  const timestamp = delivery.headers['x-slack-request-timestamp'];
  const signature = createHmac('sha256', options.secret ?? SECRET)
    .update(`v0:${timestamp}:`)
    .update(body)
    .digest('hex');
  return {
    body,
    headers: { ...delivery.headers, 'x-slack-signature': `v0=${signature}` },
    now: new Date(
      (Number(timestamp) + (options.receivedAfterSeconds ?? 1)) * 1000,
    ),
  };
}

describe('Slack webhooks', () => {
  it('answers the Request URL check with its challenge', () => {
    expect(
      slack().verifyWebhook(delivered(captured('url-verification'))),
    ).toEqual({
      kind: 'url_verification',
      challenge: 'synthetic-challenge-0000000000000000000000000000000',
    });
  });

  it('reads the app being uninstalled as a notice for the Slack workspace, named by its event', () => {
    expect(
      slack().verifyWebhook(delivered(captured('app-uninstalled'))),
    ).toEqual({
      kind: 'notice',
      deliveryId: 'Ev00000000A1',
      externalId: 'T00000000A0',
    });
  });

  it("reads the bot's token being revoked as a notice for the Slack workspace", () => {
    expect(
      slack().verifyWebhook(delivered(captured('tokens-revoked'))),
    ).toEqual({
      kind: 'notice',
      deliveryId: 'Ev00000000A2',
      externalId: 'T00000000A0',
    });
  });

  it("ignores a revoke that names only a person's tokens, not the bot's", () => {
    // Synthetic edit of the captured revoke: the bot's token moved to `oauth`.
    const revoked = captured('tokens-revoked');
    const personOnly = {
      ...revoked,
      body: {
        ...revoked.body,
        event: {
          ...(revoked.body.event as object),
          tokens: { oauth: ['U00000000A0'], bot: [] },
        },
      },
    };

    expect(slack().verifyWebhook(delivered(personOnly))).toEqual({
      kind: 'ignored',
    });
  });

  it('refuses a delivery signed with another secret', () => {
    expect(
      slack().verifyWebhook(
        delivered(captured('app-uninstalled'), { secret: 'another-secret' }),
      ),
    ).toEqual({ kind: 'invalid' });
  });

  it('refuses a delivery received more than five minutes after Slack signed it', () => {
    expect(
      slack().verifyWebhook(
        delivered(captured('app-uninstalled'), { receivedAfterSeconds: 301 }),
      ),
    ).toEqual({ kind: 'invalid' });
  });
});

describe('Connecting Slack', () => {
  it('exchanges the code for the bot token and names the Slack workspace it was installed in', async () => {
    const { baseUrl } = await serveVendorAnswers({
      'POST /oauth.v2.access': capturedAnswer('slack', 'oauth-access'),
    });

    await expect(
      slack(baseUrl).completeConnect({
        code: 'slack-code',
        redirectUri: 'http://localhost:3000/integrations/callback/slack',
      }),
    ).resolves.toEqual({
      kind: 'connected',
      externalId: 'synthetic-id-10',
      externalName: 'synthetic-name-11',
      paused: false,
      credentials: { accessToken: 'synthetic-access-token' },
    });
  });
});
