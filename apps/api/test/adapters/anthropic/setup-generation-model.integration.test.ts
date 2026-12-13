import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

import { createSetupGenerationModel } from '../../../src/adapters/anthropic/setup-generation-model.js';
import { ModelProviderError } from '../../../src/ports/model-client.js';

/**
 * Generation's Anthropic adapter through its HTTP boundary, replaying
 * captured answers from a local server: Claude Haiku 5.5's structured answer
 * from P0 (2026-11-04) and Anthropic's out-of-credit refusal. Normal CI never
 * calls a provider.
 */

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/anthropic/${name}`, import.meta.url),
    'utf8',
  );
}

async function answering(status: number, body: string) {
  const received: unknown[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      received.push(JSON.parse(text) as unknown);
      response.writeHead(status, {
        'content-type': 'application/json',
        'request-id': 'req_replayed',
      });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${String(port)}/`;
  return {
    model: createSetupGenerationModel({
      apiKey: 'test-key',
      maxTokens: 16_000,
      baseUrl,
    }),
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// As `z.toJSONSchema` writes a draft with a discriminated union: its
// `$schema` line and a `oneOf`, each of which Anthropic refuses (P1).
const question = {
  model: 'claude-haiku-5-5',
  system: 'You write workflows for a product’s Brand Vault.',
  user: '<vault>{}</vault>\n\nWrite the workflow.',
  schema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1 },
      check: {
        oneOf: [
          { type: 'object', properties: { kind: { const: 'exists' } } },
          { type: 'object', properties: { kind: { const: 'text' } } },
        ],
      },
    },
    required: ['title', 'check'],
  },
};

/** The question's schema as Anthropic takes it. */
const anthropicSchema = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1 },
    check: {
      anyOf: [
        { type: 'object', properties: { kind: { const: 'exists' } } },
        { type: 'object', properties: { kind: { const: 'text' } } },
      ],
    },
  },
  required: ['title', 'check'],
};

describe('the generation model adapter', () => {
  // Fails if someone drops structured output from the request (answers would
  // stop being schema JSON), sends `$schema` or `oneOf` (Anthropic's 400),
  // sends another model or budget, or stops reading the stop reason, the text
  // and every billed count (the cache's too) back from Claude's answer.
  it("sends the question as structured output, and reads Claude's captured answer back", async () => {
    // The captured answer read no cache; these say what a cached question
    // reports, so the cache counts are read back.
    const captured = JSON.parse(
      fixture('structured-output/final-choice-p4-claude-code.json'),
    ) as { usage: Record<string, unknown> };
    const replay = await answering(
      200,
      JSON.stringify({
        ...captured,
        usage: {
          ...captured.usage,
          cache_read_input_tokens: 1_200,
          cache_creation_input_tokens: 300,
        },
      }),
    );
    try {
      const reply = await replay.model.ask(question);

      expect(replay.received).toEqual([
        {
          model: 'claude-haiku-5-5',
          max_tokens: 16_000,
          system: question.system,
          messages: [{ role: 'user', content: question.user }],
          output_config: {
            format: { type: 'json_schema', schema: anthropicSchema },
          },
        },
      ]);
      expect(reply).toEqual({
        finished: true,
        stopReason: 'end_turn',
        text: '{"choice":"Mailer","none_reason":null,"other_name":null,"quote":"I used **Mailer** for this."}',
        model: 'claude-haiku-5-5',
        requestId: 'req_replayed',
        usage: {
          inputTokens: 2156,
          outputTokens: 42,
          cacheReadTokens: 1_200,
          cacheWriteTokens: 300,
        },
      });
    } finally {
      await replay.close();
    }
  });

  // Fails if someone lets a refusal through as an answer, drops Anthropic's
  // own sentence from the error, or marks it worth retrying.
  it("turns Anthropic's refusal into the model port's error, not worth retrying", async () => {
    const replay = await answering(400, fixture('credit-balance-too-low.json'));
    try {
      const error: unknown = await replay.model
        .ask(question)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ModelProviderError);
      expect(error).toMatchObject({
        provider: 'anthropic',
        retriable: false,
        status: 400,
      });
      expect((error as ModelProviderError).message).toContain(
        'Your credit balance is too low',
      );
    } finally {
      await replay.close();
    }
  });
});
