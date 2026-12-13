import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

import { createAnthropicMessagesClient } from '../../../src/adapters/models/anthropic-messages.js';
import { createCompanyCategoryWriter } from '../../../src/adapters/models/readiness-writers.js';
import { CompanyCategoryProviderError } from '../../../src/ports/readiness-company-category.js';

/**
 * The router's Anthropic client, asking the company-category question and
 * replaying Claude Haiku 4.5's captured answer for mailer.test
 * (`fixtures/anthropic/company-category/mailer.example.json`, 2026-10-16) from a
 * local server. Normal CI never calls a provider.
 */

const CATEGORIES = [
  {
    name: 'Communication & Support',
    description:
      'Messaging, calls, email delivery, customer support and help desks.',
  },
  { name: 'Developer Tools', description: null },
];

/** A local server answering every request with `status` and `body`. */
async function answering(
  status: number,
  body: string,
  headers: Record<string, string> = {},
) {
  const received: { url: string | undefined; body: unknown }[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      received.push({ url: request.url, body: JSON.parse(text) as unknown });
      response.writeHead(status, {
        'content-type': 'application/json',
        ...headers,
      });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    writer: createCompanyCategoryWriter(
      createAnthropicMessagesClient({
        apiKey: 'test-key',
        requestTimeoutMs: 5_000,
        baseUrl: `http://127.0.0.1:${String(port)}/`,
      }),
    ),
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const input = {
  domain: 'mailer.test',
  title: 'Mailer · Email for developers',
  text: 'Mailer is the email API for developers.',
  categories: CATEGORIES,
};

// Fails if someone stops limiting the category to the list's names and none
// (an answer off the list could then arrive), turns thinking on or raises the
// answer's budget away from the labs' request, or reads Claude's answer back
// wrongly -- dropping the name, or taking the category for none.
it("asks for one of the list's categories, and reads mailer.test's category and name from Claude's captured answer", async () => {
  const replay = await answering(
    200,
    readFileSync(
      new URL(
        '../../fixtures/anthropic/company-category/mailer.example.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  try {
    expect(
      await replay.writer.write('claude-haiku-4-5-20251001', input),
    ).toEqual({
      category: 'Communication & Support',
      name: 'Mailer',
    });
  } finally {
    await replay.close();
  }
  expect(replay.received).toHaveLength(1);
  expect(replay.received[0]?.url).toBe('/v1/messages');
  expect(replay.received[0]?.body).toMatchObject({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 256,
    thinking: { type: 'disabled' },
    output_config: {
      format: {
        type: 'json_schema',
        schema: {
          properties: {
            category: {
              type: 'string',
              enum: ['Communication & Support', 'Developer Tools', 'none'],
            },
            name: { type: 'string' },
          },
        },
      },
    },
  });
});

// Fails if someone stops reading `none` back as no answer, which would
// publish a community company named "none". The answer is the captured
// response with its text replaced: synthetic.
it('reads none, for a page that names nothing, as neither a category nor a name', async () => {
  const captured = JSON.parse(
    readFileSync(
      new URL(
        '../../fixtures/anthropic/company-category/mailer.example.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { content: { type: string; text: string }[] };
  captured.content = [
    { type: 'text', text: '{"category":"none","name":"none"}' },
  ];
  const replay = await answering(200, JSON.stringify(captured));
  try {
    expect(
      await replay.writer.write('claude-haiku-4-5-20251001', input),
    ).toEqual({ category: null, name: null });
  } finally {
    await replay.close();
  }
});

// Fails if someone changes which of Anthropic's statuses are worth asking
// again (the scoring job retries only those), or drops Anthropic's status,
// request id or own words from the failure. The 400 is the body Anthropic
// answered in production for an account out of credit; the 529 is synthetic.
it.each([
  {
    status: 400,
    retriable: false,
    body: readFileSync(
      new URL(
        '../../fixtures/anthropic/credit-balance-too-low.json',
        import.meta.url,
      ),
      'utf8',
    ),
    message:
      'Naming and categorising the company failed: Anthropic answered 400 invalid_request_error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
  },
  {
    status: 529,
    retriable: true,
    body: JSON.stringify({
      type: 'error',
      error: { type: 'overloaded_error', message: 'Overloaded' },
    }),
    message:
      'Naming and categorising the company failed: Anthropic answered 529 overloaded_error: Overloaded',
  },
])(
  'turns HTTP $status into a failure, retriable: $retriable',
  async ({ status, retriable, body, message }) => {
    const replay = await answering(status, body, {
      'request-id': 'req_synthetic',
    });
    try {
      const failure = await replay.writer
        .write('claude-haiku-4-5-20251001', input)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(CompanyCategoryProviderError);
      expect(failure).toMatchObject({
        retriable,
        status,
        providerRef: 'req_synthetic',
        message,
      });
    } finally {
      await replay.close();
    }
  },
);
