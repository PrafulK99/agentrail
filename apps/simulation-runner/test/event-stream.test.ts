import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';

import { eventEnvelopeStream } from '../src/record/event-stream.js';

/**
 * What the reader has to survive. A container killed mid-write leaves a line
 * with no newline on the end of it, and a real run's stdout arrives in chunks
 * that have nothing to do with where its lines are -- a single measured agent
 * event was 33 KB. Losing the last line would lose the last thing that
 * happened, and splicing an unparseable one into the envelope would break
 * every reader after it.
 */
describe('enveloping the container event stream', () => {
  const at = new Date('2026-09-21T10:03:02.114Z');
  const envelope = async (
    chunks: readonly (string | Buffer)[],
  ): Promise<string[]> => {
    const out = await text(
      Readable.from(chunks).pipe(eventEnvelopeStream(() => at)),
    );
    return out.length === 0 ? [] : out.trimEnd().split('\n');
  };

  const cases: ReadonlyArray<
    readonly [string, readonly (string | Buffer)[], string[]]
  > = [
    [
      'wraps a complete line without touching it',
      ['{"type":"assistant","n":1}\n'],
      ['{"seq":1,"t":"…","event":{"type":"assistant","n":1}}'],
    ],
    [
      'joins a line split across chunks',
      ['{"type":"assi', 'stant","n":1}\n'],
      ['{"seq":1,"t":"…","event":{"type":"assistant","n":1}}'],
    ],
    [
      'keeps a trailing line that never got its newline',
      ['{"a":1}\n{"b":2'],
      [
        '{"seq":1,"t":"…","event":{"a":1}}',
        '{"seq":2,"t":"…","raw":"{\\"b\\":2"}',
      ],
    ],
    [
      'keeps a line that was never JSON at all',
      ['npm warn deprecated\n'],
      ['{"seq":1,"t":"…","raw":"npm warn deprecated"}'],
    ],
    [
      'skips an empty line without spending a sequence number on it',
      ['{"a":1}\n\n{"b":2}\n'],
      [
        '{"seq":1,"t":"…","event":{"a":1}}',
        '{"seq":2,"t":"…","event":{"b":2}}',
      ],
    ],
  ];

  /**
   * The case the string cases above cannot reach. A container's output is
   * bytes, and a pipe splits them wherever the kernel stopped -- which is
   * routinely inside a multi-byte character. Feeding strings can never
   * reproduce it, because a JavaScript string is already character-aligned,
   * and the corruption it hides is silent: the line still parses, so it is
   * stored as an ordinary event with nothing marked missing.
   */
  it('keeps a character whose bytes arrive in two chunks', async () => {
    const original = 'café ☕ 🎉 done';
    const bytes = Buffer.from(
      `${JSON.stringify({ type: 'text', text: original })}\n`,
      'utf8',
    );
    const splitAt = bytes.indexOf(Buffer.from('🎉', 'utf8')) + 2;

    const out = await text(
      Readable.from([bytes.subarray(0, splitAt), bytes.subarray(splitAt)]).pipe(
        eventEnvelopeStream(() => at),
      ),
    );

    const stored = JSON.parse(out.trim()) as { event?: { text?: string } };
    expect(stored.event?.text).toBe(original);
  });

  it.each(cases)('%s', async (_name, chunks, expected) => {
    const lines = await envelope(chunks);
    expect(lines.map((line) => line.replace(/"t":"[^"]+"/, '"t":"…"'))).toEqual(
      expected,
    );
    for (const line of lines) {
      expect(() => {
        JSON.parse(line);
      }).not.toThrow();
    }
  });
});
