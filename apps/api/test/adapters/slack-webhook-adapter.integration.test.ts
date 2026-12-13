import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NonRetriableError } from 'inngest';
import { afterEach, describe, expect, it } from 'vitest';

import { createSlackWebhookSignupNoticeSender } from '../../src/adapters/slack-webhook/slack-webhook-adapter.js';
import {
  SignupNoticeRejectedError,
  SignupNoticeUnavailableError,
} from '../../src/ports/signup-notice.js';

/**
 * The Slack incoming-webhook adapter against a local server standing in for
 * the webhook. It reads nothing from an answer but its status, so no
 * captured payload is replayed: what is proven is the request it sends and
 * how it names each answer. Normal CI never calls Slack.
 */

/** The webhook's path is its secret, as on hooks.slack.com. */
const WEBHOOK_PATH = '/services/T000/B000/webhook-secret';

interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** Answers every request with `status`, or never answers when it is null. */
async function serve(status: number | null) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
      });
      if (status === null) return;
      response.writeHead(status, {
        'content-type': 'text/plain',
        'x-slack-req-id': 'slack-request-1',
      });
      response.end(status === 200 ? 'ok' : 'no_service');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    received,
    sender: createSlackWebhookSignupNoticeSender({
      webhookUrl: `http://127.0.0.1:${String(port)}${WEBHOOK_PATH}`,
      requestTimeoutMs: status === null ? 200 : 5_000,
      environment: 'prod',
    }),
  };
}

describe('Slack webhook sign-up notice sender', () => {
  it('posts the sign-up as Slack text to the webhook, with the address shown as it is', async () => {
    const { received, sender } = await serve(200);

    await sender.send({ email: 'o&brien@example.com' });

    expect(received).toEqual([
      {
        method: 'POST',
        url: WEBHOOK_PATH,
        headers: expect.objectContaining({
          'content-type': 'application/json',
        }) as IncomingHttpHeaders,
        body: {
          text: 'New sign-up on Agentrail (prod): o&amp;brien@example.com',
        },
      },
    ]);
  });

  it.each([
    [400, SignupNoticeRejectedError],
    [403, SignupNoticeRejectedError],
    [404, SignupNoticeRejectedError],
    [410, SignupNoticeRejectedError],
    [429, SignupNoticeUnavailableError],
    [500, SignupNoticeUnavailableError],
    [503, SignupNoticeUnavailableError],
  ])(
    "names HTTP %i as %O with Slack's code and request id, without the webhook or the address",
    async (status, expected) => {
      const { sender } = await serve(status);

      const failure = await sender.send({ email: 'person@example.com' }).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(expected);
      // A revoked webhook or archived channel stops at once; Slack busy or
      // down is left for the job to retry.
      expect(failure instanceof NonRetriableError).toBe(
        expected === SignupNoticeRejectedError,
      );
      expect(failure).toMatchObject({
        status,
        code: 'no_service',
        message: `Posting the sign-up to Slack failed: Slack answered HTTP ${String(status)} no_service (request slack-request-1)`,
      });
    },
  );

  it('names an answer that never arrives as unavailable', async () => {
    const { sender } = await serve(null);

    const failure = await sender.send({ email: 'person@example.com' }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(SignupNoticeUnavailableError);
    expect(failure).toMatchObject({ status: null });
  });
});
