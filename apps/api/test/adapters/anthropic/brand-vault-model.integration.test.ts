import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

import { createBrandVaultModel } from '../../../src/adapters/anthropic/brand-vault-model.js';
import { ModelProviderError } from '../../../src/ports/model-client.js';

/**
 * The Brand Vault's Anthropic adapter through its HTTP boundary, replaying
 * Claude Haiku 5.5's captured structured answer from P0 (2026-11-04) from a
 * local server, as the stream of events the Messages API sends for it (the
 * answer was captured whole; the events around it are written here). Normal
 * CI never calls a provider.
 */

/** The captured answer as Messages API stream events: its text in one delta. */
function streamOf(captured: {
  content: { type: string; text: string }[];
  stop_reason: string;
  usage: { input_tokens: number; output_tokens: number };
}): string {
  const text = captured.content.find(({ type }) => type === 'text')?.text;
  const events = [
    {
      type: 'message_start',
      message: {
        ...captured,
        content: [],
        stop_reason: null,
        // The captured answer read no cache; these say what a cached
        // question's start reports, so the cache counts are read back.
        usage: {
          input_tokens: captured.usage.input_tokens,
          output_tokens: 0,
          cache_read_input_tokens: 1_200,
          cache_creation_input_tokens: 300,
        },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: captured.stop_reason, stop_sequence: null },
      usage: { output_tokens: captured.usage.output_tokens },
    },
    { type: 'message_stop' },
  ];
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
}

/** A local server answering every request with the captured answer's stream. */
async function replay(): Promise<{
  received: Record<string, unknown>[];
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const captured = readFileSync(
    new URL(
      '../../fixtures/anthropic/structured-output/final-choice-p4-claude-code.json',
      import.meta.url,
    ),
    'utf8',
  );
  const received: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      received.push(JSON.parse(text) as Record<string, unknown>);
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'request-id': 'req_replayed',
      });
      response.end(
        streamOf(JSON.parse(captured) as Parameters<typeof streamOf>[0]),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    received,
    baseUrl: `http://127.0.0.1:${String(port)}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("the Brand Vault's Anthropic adapter", () => {
  // Fails if someone sends the schema as Zod writes it (its `$schema` line
  // and `oneOf`, each Anthropic's 400, so every profile and jobs question
  // would be refused), changes the token ceiling, or stops reading a
  // finished answer and every billed count (the cache's too) back.
  it("sends structured output in Anthropic's schema rules, and reads Claude's answer and tokens back", async () => {
    const { received, baseUrl, close } = await replay();
    const model = createBrandVaultModel({ apiKey: 'test-key', baseUrl });
    const variant = (kind: string) => ({
      type: 'object',
      properties: { kind: { const: kind } },
    });
    try {
      const reply = await model.ask({
        model: 'claude-sonnet-5-5',
        system: 'You read a company’s own pages.',
        user: '<documents></documents>\n\nWhich products does it sell?',
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { source: { oneOf: [variant('page'), variant('doc')] } },
          required: ['source'],
        },
      });

      expect(received).toEqual([
        {
          model: 'claude-sonnet-5-5',
          max_tokens: 16_000,
          stream: true,
          system: 'You read a company’s own pages.',
          messages: [
            {
              role: 'user',
              content:
                '<documents></documents>\n\nWhich products does it sell?',
            },
          ],
          output_config: {
            format: {
              type: 'json_schema',
              schema: {
                type: 'object',
                properties: {
                  source: { anyOf: [variant('page'), variant('doc')] },
                },
                required: ['source'],
              },
            },
          },
        },
      ]);
      expect(reply).toMatchObject({
        finished: true,
        stopReason: 'end_turn',
        requestId: 'req_replayed',
      });
      expect(reply.text).toContain('"choice":"Mailer"');
      expect(reply.model).toBe('claude-haiku-5-5');
      expect(reply.usage).toEqual({
        inputTokens: 2156,
        outputTokens: 42,
        cacheReadTokens: 1_200,
        cacheWriteTokens: 300,
      });
    } finally {
      await close();
    }
  });

  // Fails if someone drops a question's own ceiling (the jobs answer for
  // ten products would stop at 16,000 tokens, and Mailer's four already
  // took 12,705), or sends it without streaming, which the SDK refuses
  // above about 21,000 tokens.
  it("sends a question's own ceiling, streamed", async () => {
    const { received, baseUrl, close } = await replay();
    const model = createBrandVaultModel({ apiKey: 'test-key', baseUrl });
    try {
      const reply = await model.ask({
        model: 'claude-sonnet-5-5',
        system: 'You read a company’s documentation indexes.',
        user: '<documents></documents>\n\nList the jobs.',
        schema: { type: 'object', properties: {} },
        maxTokens: 64_000,
      });

      expect(received).toMatchObject([{ max_tokens: 64_000, stream: true }]);
      expect(reply.finished).toBe(true);
    } finally {
      await close();
    }
  });
});

/** A local server answering every request with `status` and this JSON body. */
async function refusing(
  status: number,
  body: string,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(status, {
        'content-type': 'application/json',
        'request-id': 'req_refused',
      });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("the Brand Vault's Anthropic adapter, refused", () => {
  // Agentrail's research run of 2026-11-23 met this 400 on every question
  // (the body is the one measured 2026-11-13 on our own key,
  // `fixtures/anthropic/credit-balance-too-low.json`). Fails if someone
  // stops marking it, or a spend limit's 429, as a refusal of the account
  // (research then takes it as one failed question and goes on), or marks
  // another 400 as one.
  it.each([
    {
      status: 400,
      body: readFileSync(
        new URL(
          '../../fixtures/anthropic/credit-balance-too-low.json',
          import.meta.url,
        ),
        'utf8',
      ),
      accountRefusal: 'credit',
    },
    {
      status: 429,
      body: JSON.stringify({
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: 'spend limit reached',
          details: { error_code: 'enforced_spend_limit_reached' },
        },
      }),
      accountRefusal: 'credit',
    },
    {
      status: 400,
      body: JSON.stringify({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'prompt is too long: 210000 tokens > 200000 maximum',
        },
      }),
      accountRefusal: null,
    },
  ])(
    'marks HTTP $status as a refusal of the account: $accountRefusal',
    async ({ status, body, accountRefusal }) => {
      const { baseUrl, close } = await refusing(status, body);
      const model = createBrandVaultModel({ apiKey: 'test-key', baseUrl });
      try {
        const failure = await model
          .ask({
            model: 'claude-sonnet-5-5',
            system: 'You read a company’s own pages.',
            user: 'Which products does it sell?',
            schema: { type: 'object', properties: {} },
          })
          .then(
            () => undefined,
            (thrown: unknown) => thrown,
          );
        expect(failure).toBeInstanceOf(ModelProviderError);
        expect(failure).toMatchObject({
          status,
          accountRefusal,
          providerRef: 'req_refused',
        });
      } finally {
        await close();
      }
    },
  );
});
