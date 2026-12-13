import type { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import {
  constants,
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createZstdDecompress,
} from 'node:zlib';

import {
  mayCarryRefusal,
  refusalInEvent,
  type RefusalReason,
} from '../forwarding/provider-refusal.js';
import { createJsonUsageReader } from './json-usage.js';
import {
  endsAnswer,
  mayCarryUsage,
  mayEndAnswer,
  UnreadableUsageError,
  usageAfter,
  type CallUsage,
} from './provider-usage.js';

/**
 * What an ordinary call spent, read from a copy of its answer.
 *
 * The answer itself is forwarded untouched; this reads the same bytes beside
 * it, and nothing waits for it. A model's answer arrives as server-sent
 * events or a JSON response. The copy uses the provider's content encoding.
 * The event reader parses usage, completion and refusal events. The JSON
 * reader keeps only the top-level fields needed to report usage.
 *
 * A refusal inside the stream -- Anthropic's `error` event, the Responses
 * API's `response.failed` or `error`, a Gemini error chunk -- is passed on as
 * soon as it is read, beside the usage and whatever becomes of it.
 */

/** A refusal read from inside an answer, with the status and wait it named, if any. */
export type StreamRefusal = {
  readonly reason: RefusalReason;
  readonly status?: number;
  readonly waitMs?: number;
};

export interface StreamUsageReading {
  /** The last usage the answer gave. Absent when it gave none. */
  readonly usage?: CallUsage;
  /** Why the answer could not be read, when it could not. */
  readonly usageUnreadable?: unknown;
  /** Whether the provider's own end of the answer was read. */
  readonly completed: boolean;
}

export interface StreamUsageReader {
  write(chunk: Buffer): void;
  /**
   * `complete` is whether the provider finished the answer. One cut short --
   * the agent hung up, the token expired -- ends mid-stream by our own doing,
   * so what was read is kept and the missing end is not a fault.
   */
  finish(complete: boolean): Promise<StreamUsageReading>;
}

type Decompressor = Transform & { flush(callback: () => void): void };

/**
 * The encodings the agents offer, by the name a provider answers with. Each
 * flushes what it has decoded on every write: left to itself a decompressor
 * holds its output until 16 KiB have built up, and an answer the agent
 * abandoned is often smaller -- measured, OpenCode's 3.5 KB title call -- and
 * ends without the stream's end, which discards whatever was held.
 */
const DECOMPRESSORS: Readonly<Record<string, () => Decompressor>> = {
  gzip: () => createGunzip({ flush: constants.Z_SYNC_FLUSH }),
  deflate: () => createInflate({ flush: constants.Z_SYNC_FLUSH }),
  br: () => createBrotliDecompress({ flush: constants.BROTLI_OPERATION_FLUSH }),
  zstd: () => createZstdDecompress({ flush: constants.ZSTD_e_flush }),
};

export function createStreamUsageReader(
  contentEncoding: string | undefined,
  onRefusal: (refusal: StreamRefusal) => void,
  format: 'events' | 'json' = 'events',
): StreamUsageReader {
  let usage: CallUsage | undefined;
  let completed = false;
  let unreadable: unknown;
  const decoder = new StringDecoder('utf8');
  /** The text after the last line break, which the next chunk continues. */
  let partial = '';

  const readLine = (line: string): void => {
    if (unreadable !== undefined) return;
    if (!line.startsWith('data:')) return;
    const carriesUsage = mayCarryUsage(line);
    const mayEnd = mayEndAnswer(line);
    const mayRefuse = mayCarryRefusal(line);
    if (!carriesUsage && !mayEnd && !mayRefuse) return;
    try {
      const event: unknown = JSON.parse(line.slice('data:'.length));
      if (mayRefuse) {
        const refusal = refusalInEvent(event);
        if (refusal !== undefined) onRefusal(refusal);
      }
      if (mayEnd && endsAnswer(event)) completed = true;
      if (carriesUsage) usage = usageAfter(event, usage);
    } catch (error: unknown) {
      // Malformed JSON, an event not the shape its type promises, or events
      // out of order: each means this answer cannot be read, and the reason
      // goes to the call's log line.
      unreadable = error;
    }
  };

  const readText = (text: string): void => {
    const joined = partial + text;
    const lastBreak = joined.lastIndexOf('\n');
    partial = joined.slice(lastBreak + 1);
    if (lastBreak === -1) return;
    for (const line of joined.slice(0, lastBreak).split('\n')) readLine(line);
  };

  const json = format === 'json' ? createJsonUsageReader() : undefined;
  const readBytes = (bytes: Buffer): void => {
    if (unreadable !== undefined) return;
    if (json === undefined) {
      readText(decoder.write(bytes));
      return;
    }
    try {
      json.write(bytes);
    } catch (error: unknown) {
      unreadable = error;
    }
  };

  const finishReading = (
    complete: boolean,
    flushPartialLine = complete,
  ): void => {
    if (json === undefined) {
      readText(decoder.end());
      if (flushPartialLine) readLine(partial);
      return;
    }
    if (unreadable !== undefined) return;
    try {
      ({ usage, completed } = json.finish(complete));
    } catch (error: unknown) {
      unreadable = error;
    }
  };

  const result = (): StreamUsageReading => ({
    ...(usage === undefined ? {} : { usage }),
    ...(unreadable === undefined ? {} : { usageUnreadable: unreadable }),
    completed,
  });

  const encoding =
    contentEncoding === undefined || contentEncoding === 'identity'
      ? undefined
      : contentEncoding;
  const decompress =
    encoding === undefined ? undefined : DECOMPRESSORS[encoding];
  if (encoding !== undefined && decompress === undefined) {
    unreadable = new UnreadableUsageError(
      `the answer is encoded as ${encoding}, which this gateway does not read`,
    );
  }
  const decompressor = decompress?.();
  /** Set once an answer known to be cut short is being finished. */
  let cut = false;
  decompressor?.on('data', readBytes);
  decompressor?.on('error', (error: unknown) => {
    // An answer that was cut ends where no compressed stream may, and saying
    // so is the decompressor's last word on it; that is not a fault.
    if (!cut) unreadable ??= error;
  });

  return {
    write(chunk) {
      if (unreadable !== undefined) return;
      if (decompressor === undefined) readBytes(chunk);
      else decompressor.write(chunk);
    },

    finish(complete) {
      if (decompressor === undefined || unreadable !== undefined) {
        finishReading(complete);
        return Promise.resolve(result());
      }
      // Flushed before it is ended. Ending decodes the last write together
      // with the end of the stream, and for an answer that was cut that step
      // fails and takes the last write's text with it -- measured, the text
      // of the very event that carried the usage.
      return new Promise((resolve) => {
        decompressor.flush(() => {
          cut = !complete;
          decompressor.once('end', () => {
            finishReading(complete, true);
            resolve(result());
          });
          decompressor.once('error', () => {
            resolve(result());
          });
          decompressor.end();
        });
      });
    },
  };
}
