import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { createCustomerIoEmailSender } from '../../src/adapters/customer-io/customer-io-adapter.js';
import {
  EmailProviderUnavailableError,
  EmailRejectedError,
} from '../../src/ports/email-sender.js';

/**
 * The Customer.io adapter against a local server standing in for the
 * Transactional API. It reads nothing from an answer but its status, so no
 * captured payload is replayed: what is proven is the request it sends and
 * how it names each answer. Normal CI never calls Customer.io.
 */

const EMAIL = {
  template: 'notification_check',
  to: 'person@example.test',
  data: { workspaceName: 'Acme' },
};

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
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        '{"meta":{"error":"echoes the address person@example.test"}}',
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    received,
    sender: createCustomerIoEmailSender({
      apiKey: 'app-api-key',
      requestTimeoutMs: status === null ? 200 : 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    }),
  };
}

describe('Customer.io email sender', () => {
  it('sends the template by Trigger Name to the person identified by email, with the App API key', async () => {
    const { received, sender } = await serve(200);

    await sender.send(EMAIL);

    expect(received).toEqual([
      {
        method: 'POST',
        url: '/v1/send/email',
        headers: expect.objectContaining({
          authorization: 'Bearer app-api-key',
        }) as IncomingHttpHeaders,
        body: {
          transactional_message_id: 'notification_check',
          to: 'person@example.test',
          identifiers: { email: 'person@example.test' },
          message_data: { workspaceName: 'Acme' },
        },
      },
    ]);
  });

  it('keeps a sensitive email out of the delivery log and link tracking, and sends it to an unsubscribed person', async () => {
    const { received, sender } = await serve(200);

    await sender.send({
      template: 'auth_sign_in_code',
      to: 'person@example.test',
      data: { code: '482913', expires_in_minutes: 10 },
      sensitive: true,
    });

    expect(received[0]?.body).toEqual({
      transactional_message_id: 'auth_sign_in_code',
      to: 'person@example.test',
      identifiers: { email: 'person@example.test' },
      message_data: { code: '482913', expires_in_minutes: 10 },
      disable_message_retention: true,
      tracked: false,
      send_to_unsubscribed: true,
    });
  });

  it.each([
    [400, EmailRejectedError],
    [401, EmailRejectedError],
    [404, EmailRejectedError],
    [429, EmailProviderUnavailableError],
    [500, EmailProviderUnavailableError],
    [503, EmailProviderUnavailableError],
  ])(
    'names HTTP %i as %O, with the template and none of the answer',
    async (status, expected) => {
      const { sender } = await serve(status);

      const failure = await sender.send(EMAIL).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(expected);
      expect(failure).toMatchObject({
        status,
        message: `Sending the notification_check email failed: Customer.io answered HTTP ${String(status)}`,
      });
    },
  );

  it('names an answer that never arrives as unavailable', async () => {
    const { sender } = await serve(null);

    const failure = await sender.send(EMAIL).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EmailProviderUnavailableError);
    expect(failure).toMatchObject({ status: null });
  });
});
