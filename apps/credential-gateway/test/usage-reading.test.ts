import { describe, expect, it } from 'vitest';

import type { CallUsage } from '../src/usage/provider-usage.js';
import { createStreamUsageReader } from '../src/usage/sse-usage.js';
import { createWebSocketUsageReader } from '../src/usage/websocket-usage.js';
import {
  codexMessages,
  compressedMessages,
  frame,
  gzippedEventByEvent,
  UPGRADE_ANSWER,
  usageFixture,
} from './support/provider-answers.js';

/**
 * What a call spent, read from answers real agents got, as the providers sent
 * them. Each answer goes in as small pieces, so a line, a compressed block or
 * a frame is split across two of them as it is on a real connection.
 */

function inPieces(bytes: Buffer, size: number): Buffer[] {
  const pieces: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += size) {
    pieces.push(bytes.subarray(at, at + size));
  }
  return pieces;
}

const claudeCodeAnswer = await gzippedEventByEvent(
  usageFixture('anthropic-messages.sse'),
);
const thinkingAnswer = await gzippedEventByEvent(
  usageFixture('anthropic-messages-thinking.sse'),
);
const geminiAnswer = Buffer.from(
  usageFixture('gemini-generate-content.sse'),
  'utf8',
);
const geminiFirstEventEnd = geminiAnswer.indexOf('\n\n') + 2;

describe('reading what an ordinary call spent', () => {
  it.each([
    {
      name: "Claude Code's answer, gzip-compressed: the last cumulative usage, not the first",
      encoding: 'gzip',
      bytes: claudeCodeAnswer.bytes,
      complete: true,
      read: {
        completed: true,
        usage: {
          model: 'claude-sonnet-5-5',
          inputTokens: 2,
          outputTokens: 177,
          cacheReadTokens: 0,
          cacheWriteTokens: 28_831,
          reasoningTokens: 0,
        },
      },
    },
    {
      name: "OpenCode's title call, uncompressed, to a model the run never named",
      encoding: undefined,
      bytes: Buffer.from(usageFixture('openai-responses.sse'), 'utf8'),
      complete: true,
      read: {
        completed: true,
        usage: {
          model: 'gpt-5.4-nano-2026-03-17',
          inputTokens: 548,
          outputTokens: 13,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
        },
      },
    },
    {
      name: 'an incomplete OpenAI response still reports spend without a completed answer',
      encoding: undefined,
      bytes: Buffer.from(
        usageFixture('openai-responses.sse').replaceAll(
          'response.completed',
          'response.incomplete',
        ),
        'utf8',
      ),
      complete: true,
      read: {
        completed: false,
        usage: {
          model: 'gpt-5.4-nano-2026-03-17',
          inputTokens: 548,
          outputTokens: 13,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
        },
      },
    },
    {
      // Fails if someone adds the thinking to the output, which already
      // holds it, or reads it from `message_start`, which never carries it:
      // only the last delta says 196 of the 366 were thinking.
      name: 'an answer that thought first: its thinking is part of its output, from the last delta',
      encoding: 'gzip',
      bytes: thinkingAnswer.bytes,
      complete: true,
      read: {
        completed: true,
        usage: {
          model: 'claude-haiku-5-5',
          inputTokens: 492,
          outputTokens: 366,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 196,
        },
      },
    },
    {
      // The agent hung up after the first event: what arrived is kept, and
      // the missing end of the compressed stream is ours, not a fault.
      name: 'an answer cut short after its first usage',
      encoding: 'gzip',
      bytes: claudeCodeAnswer.bytes.subarray(0, claudeCodeAnswer.eventEnds[0]),
      complete: false,
      read: {
        completed: false,
        usage: {
          model: 'claude-sonnet-5-5',
          inputTokens: 2,
          outputTokens: 16,
          cacheReadTokens: 0,
          cacheWriteTokens: 28_831,
          // Not said yet: `message_start` carries no thinking count.
          reasoningTokens: null,
        },
      },
    },
    {
      // Fails if someone leaves the cache read inside the input (Gemini's
      // prompt count includes it), leaves the thoughts out of the output
      // (Gemini counts them apart from the answer), or takes the first
      // chunk's running usage instead of the last.
      name: "Gemini's streamed answer: input less the cache read, thoughts added to the output, from the last chunk",
      encoding: undefined,
      bytes: geminiAnswer,
      complete: true,
      read: {
        completed: true,
        usage: {
          model: 'gemini-3.8-flash',
          inputTokens: 6_959 - 4_913,
          outputTokens: 51 + 1_058,
          cacheReadTokens: 4_913,
          cacheWriteTokens: 0,
          reasoningTokens: 1_058,
        },
      },
    },
    {
      // Fails if someone calls a Gemini answer complete without the
      // `finishReason` that only its last chunk carries.
      name: 'a Gemini answer cut short after its first chunk',
      encoding: undefined,
      bytes: geminiAnswer.subarray(0, geminiFirstEventEnd),
      complete: false,
      read: {
        completed: false,
        usage: {
          model: 'gemini-3.8-flash',
          inputTokens: 6_959,
          outputTokens: 25 + 1_058,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 1_058,
        },
      },
    },
  ])('$name', async ({ encoding, bytes, complete, read }) => {
    const reader = createStreamUsageReader(encoding, () => undefined);
    for (const piece of inPieces(bytes, 100)) reader.write(piece);

    await expect(reader.finish(complete)).resolves.toStrictEqual(read);
  });
});

describe("reading what a WebSocket's answers spent", () => {
  it('reports every answer on the connection, the prewarm included, as each completes', () => {
    // As the provider sent them, with two things a provider may do that this
    // capture did not: a ping between two messages, and the largest message
    // in two frames with a ping between them.
    const compressed = compressedMessages(codexMessages());
    const largest = compressed.indexOf(
      compressed.reduce((a, b) => (b.length > a.length ? b : a)),
    );
    const ping = frame(Buffer.from('keep-alive'), {
      fin: true,
      compressed: false,
      opcode: 0x9,
    });
    const frames = compressed.flatMap((payload, index) => {
      if (index !== largest) {
        return [frame(payload, { fin: true, compressed: true, opcode: 0x1 })];
      }
      const half = Math.floor(payload.length / 2);
      return [
        ping,
        frame(payload.subarray(0, half), {
          fin: false,
          compressed: true,
          opcode: 0x1,
        }),
        ping,
        frame(payload.subarray(half), {
          fin: true,
          compressed: false,
          opcode: 0x0,
        }),
      ];
    });

    const reported: CallUsage[] = [];
    const reader = createWebSocketUsageReader({
      onUsage: (usage) => {
        reported.push(usage);
      },
      onRefusal: () => undefined,
      now: () => Date.now(),
    });
    const connection = Buffer.concat([Buffer.from(UPGRADE_ANSWER), ...frames]);
    for (const piece of inPieces(connection, 100)) reader.write(piece);

    expect(reader.unreadable()).toBeUndefined();
    // OpenAI's input includes what was read from the cache and written to
    // it; each token is counted once. Its output includes the reasoning, so
    // the last two answers' 45 and 53 are within their 128 and 89: fails if
    // someone adds reasoning tokens to the output.
    expect(reported).toStrictEqual(
      [
        [10_297, 0, 0, 0, 0],
        [3, 88, 0, 11_714, 0],
        [3, 128, 11_714, 113, 45],
        [3, 89, 11_827, 181, 53],
      ].map(
        ([
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
        ]) => ({
          model: 'gpt-6-luna',
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
        }),
      ),
    );
  });
});
