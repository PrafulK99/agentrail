import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

import { createAnthropicMessagesClient } from '../../../src/adapters/models/anthropic-messages.js';
import { ModelProviderError } from '../../../src/ports/model-client.js';

/**
 * A question can carry its own answer ceiling; a question that names
 * none keeps the client's short default; an answer and one cut off at its
 * ceiling both carry what they were billed. Replays Claude's captured answer
 * (`fixtures/anthropic/company-category/mailer.example.json`) from a local server.
 */
const captured = readFileSync(
  new URL(
    '../../fixtures/anthropic/company-category/mailer.example.json',
    import.meta.url,
  ),
  'utf8',
);

async function sentMaxTokens(
  question: Parameters<
    ReturnType<typeof createAnthropicMessagesClient>['ask']
  >[0],
) {
  let sent: { max_tokens?: number } = {};
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      sent = JSON.parse(text) as { max_tokens?: number };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(captured);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await createAnthropicMessagesClient({
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    }).ask(question);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return sent.max_tokens;
}

// Fails if someone makes the client ignore a question's own ceiling: a long
// answer would be cut off at 256 tokens and fail.
it("sends a question's own ceiling, and the default for a question with none", async () => {
  expect(
    await sentMaxTokens({
      model: 'claude-haiku-5-5',
      system: 's',
      user: 'u',
      maxTokens: 1024,
    }),
  ).toBe(1024);
  expect(
    await sentMaxTokens({ model: 'claude-haiku-5-5', system: 's', user: 'u' }),
  ).toBe(256);
});

/** A local server answering every request with `body`; its client. */
async function answeringWith(body: unknown) {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, {
        'content-type': 'application/json',
        'request-id': 'req_replayed',
      });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    client: createAnthropicMessagesClient({
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// Fails if someone drops the cache reads or writes from the reply's usage
// (cached questions would be priced as if nothing were cached), or throws
// away the usage of an answer cut off at its ceiling: it is billed all the
// same.
it('reads the billed usage in one shape, from an answer and from one cut off', async () => {
  // The captured answer read no cache; these say what a cached question
  // reports, so the cache counts are read back.
  const answer = {
    ...(JSON.parse(captured) as Record<string, unknown>),
    usage: {
      input_tokens: 300,
      output_tokens: 19,
      cache_read_input_tokens: 5_500,
      cache_creation_input_tokens: 40,
    },
  };
  const billed = {
    inputTokens: 300,
    outputTokens: 19,
    cacheReadTokens: 5_500,
    cacheWriteTokens: 40,
  };
  const question = { model: 'claude-haiku-5-5', system: 's', user: 'u' };
  const answered = await answeringWith(answer);
  const cutOff = await answeringWith({ ...answer, stop_reason: 'max_tokens' });
  try {
    const reply = await answered.client.ask(question);
    expect(reply.usage).toEqual(billed);

    const failure: unknown = await cutOff.client
      .ask(question)
      .catch((thrown: unknown) => thrown);
    expect(failure).toBeInstanceOf(ModelProviderError);
    expect((failure as ModelProviderError).answered).toEqual({
      model: 'claude-haiku-4-5-20251001',
      requestId: 'req_replayed',
      usage: billed,
    });
  } finally {
    await answered.close();
    await cutOff.close();
  }
});
