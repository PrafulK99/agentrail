import { readFileSync } from 'node:fs';
import { constants, createGzip, deflateRawSync } from 'node:zlib';

/**
 * The captured provider answers in `test/fixtures/usage`, encoded again the
 * way each provider sent them. The README there says what each one is.
 */

export function usageFixture(name: string): string {
  return readFileSync(
    new URL(`../fixtures/usage/${name}`, import.meta.url),
    'utf8',
  );
}

/**
 * An event stream gzip-compressed the way a provider streams one: flushed
 * after every event, so each is readable as soon as it arrives. `eventEnds`
 * is where each event's bytes end.
 */
export async function gzippedEventByEvent(
  text: string,
): Promise<{ bytes: Buffer; eventEnds: number[] }> {
  const gzip = createGzip();
  const chunks: Buffer[] = [];
  let length = 0;
  gzip.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    length += chunk.length;
  });
  const eventEnds: number[] = [];
  for (const event of text.split(/(?<=\n\n)/)) {
    gzip.write(event);
    await new Promise<void>((resolve) => {
      gzip.flush(constants.Z_SYNC_FLUSH, () => {
        resolve();
      });
    });
    eventEnds.push(length);
  }
  // `end` on the readable side: the trailer is out only once it has been read.
  await new Promise<void>((resolve) => {
    gzip.once('end', resolve);
    gzip.end();
  });
  return { bytes: Buffer.concat(chunks), eventEnds };
}

/** Every message on Codex's WebSocket, in the order the provider sent them. */
export function codexMessages(): string[] {
  return usageFixture('openai-responses-websocket.jsonl')
    .split('\n')
    .filter((line) => line !== '');
}

/** What a provider answers an upgrade with, compression accepted. */
export const UPGRADE_ANSWER =
  'HTTP/1.1 101 Switching Protocols\r\n' +
  'Upgrade: websocket\r\nConnection: upgrade\r\n' +
  'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n' +
  'Sec-WebSocket-Extensions: permessage-deflate\r\n\r\n';

/**
 * A server's frame: unmasked, one byte of flags and opcode, then the length
 * in the smallest form that holds it (RFC 6455).
 */
export function frame(
  payload: Buffer,
  flags: { fin: boolean; compressed: boolean; opcode: number },
): Buffer {
  const first =
    (flags.fin ? 0x80 : 0) | (flags.compressed ? 0x40 : 0) | flags.opcode;
  const length =
    payload.length < 126
      ? Buffer.from([first, payload.length])
      : payload.length < 65_536
        ? Buffer.from([first, 126, payload.length >> 8, payload.length & 0xff])
        : Buffer.concat([
            Buffer.from([first, 127]),
            (() => {
              const eight = Buffer.alloc(8);
              eight.writeBigUInt64BE(BigInt(payload.length));
              return eight;
            })(),
          ]);
  return Buffer.concat([length, payload]);
}

/**
 * Each message compressed as `permessage-deflate` with context takeover does
 * it: against the last 32 KiB of the messages before it, flushed, with the
 * flush's four trailing bytes removed (RFC 7692).
 */
export function compressedMessages(messages: readonly string[]): Buffer[] {
  let window = Buffer.alloc(0);
  return messages.map((message) => {
    const text = Buffer.from(message, 'utf8');
    const deflated = deflateRawSync(text, {
      dictionary: window,
      finishFlush: constants.Z_SYNC_FLUSH,
    });
    window = Buffer.concat([window, text]).subarray(-32_768);
    return deflated.subarray(0, deflated.length - 4);
  });
}
