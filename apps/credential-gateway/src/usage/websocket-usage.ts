import { constants, inflateRawSync } from 'node:zlib';

import {
  mayCarryRefusal,
  refusalInEvent,
} from '../forwarding/provider-refusal.js';
import type { StreamRefusal } from './sse-usage.js';
import {
  mayCarryUsage,
  UnreadableUsageError,
  usageAfter,
  type CallUsage,
} from './provider-usage.js';

/**
 * What a WebSocket's answers spent, read from a copy of what the provider
 * sent.
 *
 * Measured: Codex holds ONE connection for its whole run, and every answer on
 * it ends with a `response.completed` carrying that answer's usage -- the
 * prewarm Codex's own summary leaves out included. So each is reported as it
 * arrives rather than when the connection closes, which may be the run's end.
 *
 * The provider's frames are compressed under `permessage-deflate` (RFC 7692)
 * with context takeover: each message is compressed against the ones before
 * it, so every compressed message is inflated, in order, whether it carries
 * usage or not. The window it is compressed against is the last 32 KiB of what
 * the earlier compressed messages held, which is exactly what a raw inflate's
 * preset dictionary is -- so each message inflates on its own, synchronously,
 * with no stream to hold open.
 *
 * Only the provider's half is read: usage is in the answers, never the asks.
 *
 * Each answer's usage goes with when the provider began it: the time its
 * `response.created` was read here, so a later answer on the same connection
 * has its own. A refusal on the connection -- a `response.failed` or a
 * standalone `error` message -- is passed on as soon as it is read.
 */

export interface WebSocketUsageReader {
  write(chunk: Buffer): void;
  /** Why reading stopped, when it did. Every answer after it went uncounted. */
  readonly unreadable: () => unknown;
}

/** The largest window a provider may compress against (2^15 bytes). */
const WINDOW_BYTES = 32_768;

/** The four bytes the sender removed from the end of each message (RFC 7692). */
const MESSAGE_TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);

export function createWebSocketUsageReader(options: {
  /** Each answer's usage, with when its `response.created` was read. */
  readonly onUsage: (
    usage: CallUsage,
    answeredAt: Date,
    completed: boolean,
  ) => void;
  readonly onRefusal: (refusal: StreamRefusal) => void;
  /** Wall clock, in milliseconds. */
  readonly now: () => number;
}): WebSocketUsageReader {
  /** When each answer still open on the connection began, by its id. */
  const begun = new Map<string, Date>();
  let unreadable: unknown;
  /** False once there is nothing more to read: a refused upgrade has no answers. */
  let reading = true;
  let handshakeRead = false;
  let compressed = false;
  let takesOverContext = false;
  let window = Buffer.alloc(0);
  let pending = Buffer.alloc(0);
  /** The data message being read: its parts, and whether it is compressed. */
  let message: { parts: Buffer[]; compressed: boolean } | undefined;

  /** The provider's answer to the upgrade, once all of it has arrived. */
  const readHandshake = (): boolean => {
    const end = pending.indexOf('\r\n\r\n');
    if (end === -1) return false;
    const lines = pending.subarray(0, end).toString('latin1').split('\r\n');
    pending = pending.subarray(end + 4);
    handshakeRead = true;
    if (lines[0]?.split(' ')[1] !== '101') {
      reading = false;
      return false;
    }
    const extensions = lines
      .filter((line) =>
        line.toLowerCase().startsWith('sec-websocket-extensions:'),
      )
      .join(',')
      .toLowerCase();
    compressed = extensions.includes('permessage-deflate');
    takesOverContext = !extensions.includes('server_no_context_takeover');
    return true;
  };

  const readMessage = (data: Buffer, isCompressed: boolean): void => {
    let text = data;
    if (isCompressed) {
      text = inflateRawSync(Buffer.concat([data, MESSAGE_TAIL]), {
        dictionary: takesOverContext ? window : Buffer.alloc(0),
        finishFlush: constants.Z_SYNC_FLUSH,
      });
      if (takesOverContext) {
        window = Buffer.concat([window, text]).subarray(-WINDOW_BYTES);
      }
    }
    const json = text.toString('utf8');
    const begins = json.includes('"response.created"');
    const mayRefuse = mayCarryRefusal(json);
    if (!begins && !mayRefuse && !mayCarryUsage(json)) return;
    const event: unknown = JSON.parse(json);
    if (begins && typeOf(event) === 'response.created') {
      begun.set(responseIdOf(event), new Date(options.now()));
    }
    if (mayRefuse) {
      const refusal = refusalInEvent(event);
      if (refusal !== undefined) options.onRefusal(refusal);
    }
    const usage = usageAfter(event, undefined);
    if (usage === undefined) return;
    const id = responseIdOf(event);
    const answeredAt = begun.get(id);
    if (answeredAt === undefined) {
      throw new UnreadableUsageError(
        `the answer ${id} completed without having been created`,
      );
    }
    begun.delete(id);
    options.onUsage(usage, answeredAt, typeOf(event) === 'response.completed');
  };

  /** One frame, when a whole one has arrived. */
  const readFrame = (): boolean => {
    if (pending.length < 2) return false;
    const first = pending.readUInt8(0);
    const second = pending.readUInt8(1);
    if ((second & 0x80) !== 0) {
      throw new UnreadableUsageError(
        'the provider sent a masked frame, which no server may',
      );
    }
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (pending.length < 4) return false;
      length = pending.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (pending.length < 10) return false;
      length = Number(pending.readBigUInt64BE(2));
      offset = 10;
    }
    if (pending.length < offset + length) return false;
    const payload = pending.subarray(offset, offset + length);
    pending = pending.subarray(offset + length);

    const opcode = first & 0x0f;
    // Ping, pong and close: never compressed, and allowed between the
    // fragments of a message, so they leave the message being read alone.
    if (opcode >= 0x8) return true;
    if (opcode !== 0x0) {
      message = { parts: [], compressed: compressed && (first & 0x40) !== 0 };
    } else if (message === undefined) {
      throw new UnreadableUsageError(
        'the provider continued a message it never began',
      );
    }
    message.parts.push(payload);
    if ((first & 0x80) !== 0) {
      readMessage(Buffer.concat(message.parts), message.compressed);
      message = undefined;
    }
    return true;
  };

  return {
    write(chunk) {
      if (!reading || unreadable !== undefined) return;
      pending = Buffer.concat([pending, chunk]);
      try {
        if (!handshakeRead && !readHandshake()) return;
        let more = true;
        while (more) more = readFrame();
      } catch (error: unknown) {
        // A frame or a message that cannot be read loses the context every
        // later message is compressed against, so reading stops here and the
        // reason goes to the connection's log line.
        unreadable = error;
      }
    },
    unreadable: () => unreadable,
  };
}

function typeOf(event: unknown): unknown {
  return typeof event === 'object' && event !== null
    ? (event as Record<string, unknown>).type
    : undefined;
}

/** A Responses event's `response.id`, which pairs its beginning and end. */
function responseIdOf(event: unknown): string {
  const response =
    typeof event === 'object' && event !== null
      ? (event as Record<string, unknown>).response
      : undefined;
  const id =
    typeof response === 'object' && response !== null
      ? (response as Record<string, unknown>).id
      : undefined;
  if (typeof id !== 'string') {
    throw new UnreadableUsageError('an answer on the WebSocket has no id');
  }
  return id;
}
