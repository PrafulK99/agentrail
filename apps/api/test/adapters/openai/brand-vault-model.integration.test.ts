import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';

import { createOpenAiBrandVaultModel } from '../../../src/adapters/openai/brand-vault-model.js';

/**
 * The Brand Vault's OpenAI adapter through its HTTP boundary, replaying GPT-6
 * Luna's captured strict structured answer (2026-11-09) from a local server.
 * Normal CI never calls a provider.
 */

describe("the Brand Vault's OpenAI adapter", () => {
  // Fails if someone drops strict structured output, sends the schema's
  // `$schema` line (OpenAI's 400), or stops passing the billed tokens back:
  // the research run logs them to measure a run's spend.
  it("sends strict structured output, and reads Luna's answer and tokens back", async () => {
    const received: unknown[] = [];
    const server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
      request.on('end', () => {
        received.push(JSON.parse(text) as unknown);
        response.writeHead(200, {
          'content-type': 'application/json',
          'x-request-id': 'req_replayed',
        });
        response.end(
          readFileSync(
            new URL(
              '../../fixtures/openai/workflow-draft-response.json',
              import.meta.url,
            ),
            'utf8',
          ),
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;
    const model = createOpenAiBrandVaultModel({
      provider: 'azure',
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    });
    try {
      const reply = await model.ask({
        model: 'gpt-6-luna',
        system: '# Identity\nYou list the steps of a job.',
        user: 'Which steps does the job take?',
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { title: { type: 'string' } },
          required: ['title'],
          additionalProperties: false,
        },
      });

      expect(received).toEqual([
        {
          model: 'gpt-6-luna',
          messages: [
            {
              role: 'system',
              content: '# Identity\nYou list the steps of a job.',
            },
            { role: 'user', content: 'Which steps does the job take?' },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'answer',
              schema: {
                type: 'object',
                properties: { title: { type: 'string' } },
                required: ['title'],
                additionalProperties: false,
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
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
