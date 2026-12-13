import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { createAskAgentrailModel } from '../../../src/adapters/anthropic/ask-agentrail-adapter.js';
import { AnswerReplyError } from '../../../src/ports/ask-agentrail-model.js';

/** One real streamed Haiku 5.5 reply: thinking, then text, then a tool call. */
const STREAM = readFileSync(
  new URL(
    '../../fixtures/anthropic/ask-agentrail/stream-thinking-text-tool-use.sse',
    import.meta.url,
  ),
  'utf8',
);

/** Anthropic's answer to a call from an account out of credit, as seen in production. */
const CREDIT_BALANCE_TOO_LOW = readFileSync(
  new URL(
    '../../fixtures/anthropic/credit-balance-too-low.json',
    import.meta.url,
  ),
  'utf8',
);

/** What the capture's events say, read straight from the stream. */
function capturedDeltas(kind: string, field: string): string {
  return STREAM.split('\n')
    .filter((line) => line.startsWith('data: '))
    .map(
      (line) =>
        JSON.parse(line.slice('data: '.length)) as Record<string, unknown>,
    )
    .flatMap((event) => {
      const delta = event.delta as Record<string, unknown> | undefined;
      return event.type === 'content_block_delta' && delta?.type === kind
        ? [String(delta[field])]
        : [];
    })
    .join('');
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

async function modelAnswering(route: {
  status: number;
  contentType: string;
  body: string;
}) {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(route.status, { 'content-type': route.contentType });
      response.end(route.body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return createAskAgentrailModel({
    model: 'claude-haiku-5-5',
    apiKey: 'fixture-key',
    baseUrl: `http://127.0.0.1:${String(port)}`,
  });
}

const REQUEST = {
  maxTokens: 2_000,
  effort: 'medium' as const,
  instructions: 'You are Ask Agentrail.',
  tools: [],
  messages: [
    { role: 'user' as const, content: [{ type: 'text', text: 'Hi' }] },
  ],
};

describe('Ask Agentrail Anthropic adapter', () => {
  // This test fails if someone edits, drops or reorders the blocks a reply
  // returns: a thinking block is sent back with its signature, which
  // Anthropic checks against the exact history.
  it('returns a captured reply block for block, its text streamed as it came', async () => {
    const model = await modelAnswering({
      status: 200,
      contentType: 'text/event-stream',
      body: STREAM,
    });
    const pieces: string[] = [];
    const reply = await model.streamReply(REQUEST, {
      onText: (piece) => {
        pieces.push(piece);
        return Promise.resolve();
      },
      signal: new AbortController().signal,
    });

    expect(reply.stopped).toBe(false);
    expect(reply.stopReason).toBe('tool_use');
    expect(reply.content.map((block) => block.type)).toEqual([
      'thinking',
      'text',
      'tool_use',
    ]);
    const [thinking, text, toolUse] = reply.content;
    expect(thinking).toMatchObject({
      thinking: capturedDeltas('thinking_delta', 'thinking'),
      signature: capturedDeltas('signature_delta', 'signature'),
    });
    expect(text).toMatchObject({ text: capturedDeltas('text_delta', 'text') });
    expect(pieces.join('')).toBe(capturedDeltas('text_delta', 'text'));
    expect(toolUse).toMatchObject({
      name: 'run_operation',
      input: { name: 'tags_list', input: {} },
    });
  });

  // This test fails if someone reads an answer no retry can change as
  // retriable, or drops Anthropic's own sentence from the error.
  it('turns a refusal no retry can change into a non-retriable error in Anthropic’s words', async () => {
    const model = await modelAnswering({
      status: 400,
      contentType: 'application/json',
      body: CREDIT_BALANCE_TOO_LOW,
    });
    const reply = model.streamReply(REQUEST, {
      onText: () => Promise.resolve(),
      signal: new AbortController().signal,
    });

    const error = await reply.then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(AnswerReplyError);
    expect(error).toMatchObject({ provider: 'anthropic', retriable: false });
    expect((error as AnswerReplyError).message).toContain(
      'Your credit balance is too low',
    );
  });
});
