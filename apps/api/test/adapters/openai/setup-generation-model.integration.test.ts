import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

import { createOpenAiSetupGenerationModel } from '../../../src/adapters/openai/setup-generation-model.js';

/**
 * Generation's OpenAI adapter through its HTTP boundary, replaying GPT-6
 * Luna's strict structured answer for a workflow draft (2026-11-09) from a
 * local server. Normal CI never calls a provider.
 */

async function answering(body: string) {
  const received: unknown[] = [];
  const keys: (string | string[] | undefined)[] = [];
  const server = createServer((request, response) => {
    keys.push(request.headers['api-key']);
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      received.push(JSON.parse(text) as unknown);
      response.writeHead(200, {
        'content-type': 'application/json',
        'x-request-id': 'req_replayed',
      });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    model: createOpenAiSetupGenerationModel({
      provider: 'azure',
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    }),
    received,
    keys,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const fixture = readFileSync(
  new URL(
    '../../fixtures/openai/workflow-draft-response.json',
    import.meta.url,
  ),
  'utf8',
);

describe("generation's OpenAI adapter", () => {
  // Fails if someone drops strict structured output from OpenAI's request,
  // sends the schema's `$schema`, `oneOf` or `minLength` (each refused by
  // OpenAI's strict mode with a 400, so every workflow draft would fail), or
  // stops reading Luna's captured answer and what it billed back as a
  // finished one -- or sends
  // Azure's key as OpenAI's bearer token, which Azure refuses.
  it("sends the question as strict structured output in OpenAI's schema rules, and reads Luna's answer back", async () => {
    const replay = await answering(fixture);
    try {
      const reply = await replay.model.ask({
        model: 'gpt-6-luna',
        system: 'You write workflows for a product’s Brand Vault.',
        user: 'Write the workflow.',
        // As `z.toJSONSchema` writes a draft with a discriminated union.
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
      });

      expect(replay.keys).toEqual(['test-key']);
      expect(replay.received).toEqual([
        {
          model: 'gpt-6-luna',
          messages: [
            {
              role: 'system',
              content: 'You write workflows for a product’s Brand Vault.',
            },
            { role: 'user', content: 'Write the workflow.' },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'workflow',
              schema: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  check: {
                    anyOf: [
                      {
                        type: 'object',
                        properties: { kind: { const: 'exists' } },
                      },
                      {
                        type: 'object',
                        properties: { kind: { const: 'text' } },
                      },
                    ],
                  },
                },
                required: ['title', 'check'],
              },
              strict: true,
            },
          },
        },
      ]);
      expect(reply).toEqual({
        finished: true,
        stopReason: null,
        text: '{"title":"Define and Build Your Brand Vault"}',
        model: 'gpt-6-luna',
        requestId: 'req_replayed',
        usage: {
          inputTokens: 60,
          outputTokens: 69,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      });
    } finally {
      await replay.close();
    }
  });
});
