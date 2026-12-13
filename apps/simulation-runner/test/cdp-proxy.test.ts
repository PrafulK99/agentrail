import { describe, expect, it } from 'vitest';

import {
  acceptKey,
  type CdpMessage,
  createFrameReader,
  createMultiplexer,
  encodeFrame,
  type FrameEvent,
} from '../images/browser/cdp-proxy.ts';

/**
 * The CDP proxy's WebSocket server, written by hand (runtime LLD 6.1),
 * against RFC 6455's own vectors: the key and accept pair of section 1.3 and
 * the frames of section 5.7. Where a case needs a masked client frame the
 * RFC prints only unmasked, it is built from section 5.2's layout with
 * section 5.7's masking key, and says so.
 */

/** Section 5.7's masking key. */
const MASK = [0x37, 0xfa, 0x21, 0x3d] as const;

/** A client frame, masked with section 5.7's key (section 5.2's layout). */
function clientFrame(first: number, payload: Buffer): Buffer {
  const length = payload.length;
  const head =
    length <= 125
      ? Buffer.from([first, 0x80 | length])
      : length <= 0xffff
        ? Buffer.from([first, 0x80 | 126, length >> 8, length & 0xff])
        : Buffer.concat([
            Buffer.from([first, 0x80 | 127]),
            (() => {
              const long = Buffer.alloc(8);
              long.writeBigUInt64BE(BigInt(length));
              return long;
            })(),
          ]);
  const masked = Buffer.from(
    payload.map((byte, i) => byte ^ (MASK[i % 4] ?? 0)),
  );
  return Buffer.concat([head, Buffer.from(MASK), masked]);
}

/** Every event from feeding these bytes one at a time, as TCP may split them. */
function readByteByByte(bytes: Buffer): FrameEvent[] {
  const reader = createFrameReader();
  return [...bytes].flatMap((byte) => reader.feed(Buffer.from([byte])));
}

describe('the handshake', () => {
  // Fails if someone hashes the key without RFC 6455's GUID, or encodes the
  // digest as hex: every client then refuses the upgrade.
  it("answers section 1.3's key with section 1.3's accept", () => {
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe(
      's3pPLMBiTxaQ9kYGzzhZRbK+xOo=',
    );
  });
});

describe('reading a client frame', () => {
  // Fails if someone stops unmasking, or reads a frame before all of it has
  // arrived.
  it('reads section 5.7\'s masked "Hello", split across reads', () => {
    const frame = Buffer.from([
      0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58,
    ]);
    expect(readByteByByte(frame)).toEqual([{ kind: 'message', text: 'Hello' }]);
  });

  // Fails if someone accepts an unmasked client frame: section 5.1 says the
  // server MUST close the connection.
  it('closes on section 5.7\'s unmasked "Hello" from a client, with 1002', () => {
    const frame = Buffer.from([0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]);
    expect(createFrameReader().feed(frame)).toEqual([
      expect.objectContaining({ kind: 'fail', code: 1002 }),
    ]);
  });

  // Fails if someone joins continuation frames out of order, or drops a
  // control frame that arrives between a message's fragments. Section 5.7's
  // fragmented "Hello" with a ping between, each masked (built, section 5.2).
  it('joins fragments in order and answers a ping between them at once', () => {
    const bytes = Buffer.concat([
      clientFrame(0x01, Buffer.from('Hel')),
      clientFrame(0x89, Buffer.from('ping body')),
      clientFrame(0x80, Buffer.from('lo')),
    ]);
    expect(readByteByByte(bytes)).toEqual([
      { kind: 'ping', payload: Buffer.from('ping body') },
      { kind: 'message', text: 'Hello' },
    ]);
  });

  // Fails if someone answers a ping with an empty pong: section 5.5.3 says
  // the pong carries the ping's application data.
  it("keeps section 5.7's ping payload for its pong", () => {
    const [ping] = createFrameReader().feed(
      clientFrame(0x89, Buffer.from('Hello')),
    );
    expect(ping).toEqual({ kind: 'ping', payload: Buffer.from('Hello') });
    expect(encodeFrame(0xa, Buffer.from('Hello'))).toEqual(
      Buffer.from([0x8a, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]),
    );
  });

  // Fails if someone reads the 16- or 64-bit length wrongly: section 5.7's
  // 256-byte and 64 KiB lengths, masked (built, section 5.2).
  it('reads a 16-bit and a 64-bit length', () => {
    const short = 'a'.repeat(256);
    const long = 'b'.repeat(65_536);
    const bytes = Buffer.concat([
      clientFrame(0x81, Buffer.from(short)),
      clientFrame(0x81, Buffer.from(long)),
    ]);
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x81, 0xfe, 0x01, 0x00]));
    expect(createFrameReader().feed(bytes)).toEqual([
      { kind: 'message', text: short },
      { kind: 'message', text: long },
    ]);
  });

  // Fails if someone lets a fragment start inside another message, or a
  // continuation arrive with none started (section 5.4).
  it('closes with 1002 on a continuation with no message, or a message inside one', () => {
    expect(
      createFrameReader().feed(clientFrame(0x80, Buffer.from('lo'))),
    ).toEqual([expect.objectContaining({ kind: 'fail', code: 1002 })]);
    expect(
      createFrameReader().feed(
        Buffer.concat([
          clientFrame(0x01, Buffer.from('Hel')),
          clientFrame(0x81, Buffer.from('new')),
        ]),
      ),
    ).toEqual([expect.objectContaining({ kind: 'fail', code: 1002 })]);
  });

  // Fails if someone passes on text that is not UTF-8 (section 8.1 says
  // fail the connection, with 1007).
  it('closes with 1007 on text that is not UTF-8', () => {
    expect(
      createFrameReader().feed(clientFrame(0x81, Buffer.from([0xc3, 0x28]))),
    ).toEqual([expect.objectContaining({ kind: 'fail', code: 1007 })]);
  });
});

describe('writing a server frame', () => {
  // Fails if someone masks a server frame (section 5.1: a server MUST NOT).
  it('writes section 5.7\'s unmasked "Hello"', () => {
    expect(encodeFrame(0x1, Buffer.from('Hello'))).toEqual(
      Buffer.from([0x81, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f]),
    );
  });

  // Fails if someone writes the wrong extended length, or caps a frame's
  // size: a screenshot answer of megabytes is one frame. Section 5.7's 256
  // bytes and 64 KiB headers.
  it("writes section 5.7's 16-bit and 64-bit length headers", () => {
    expect(encodeFrame(0x1, Buffer.alloc(256)).subarray(0, 4)).toEqual(
      Buffer.from([0x81, 0x7e, 0x01, 0x00]),
    );
    expect(encodeFrame(0x1, Buffer.alloc(65_536)).subarray(0, 10)).toEqual(
      Buffer.from([0x81, 0x7f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00]),
    );
  });
});

describe('the tab in use', () => {
  // Fails if someone stops noting which page a control command acted on:
  // the simulated user would then open a consent or a link in a tab the
  // agent is not looking at.
  it('lists the page a control command last acted on first', async () => {
    const toPipe: CdpMessage[] = [];
    const multiplexer = createMultiplexer({
      toPipe: (message) => toPipe.push(message),
      logCommand: () => undefined,
      now: () => new Date(0),
    });
    const client = multiplexer.connect(
      { send: () => undefined, close: () => undefined },
      { kind: 'browser' },
    );
    // Chromium answers the root session, then auto-attaches two tabs: the
    // sign-in's and the one Playwright MCP opens.
    expect(toPipe[0]?.method).toBe('Target.attachToBrowserTarget');
    multiplexer.fromPipe({ id: 1, result: { sessionId: 'root' } });
    await Promise.resolve();
    for (const [sessionId, targetId] of [
      ['session-sign-in', 'TAB-SIGN-IN'],
      ['session-agent', 'TAB-AGENT'],
    ] as const) {
      multiplexer.fromPipe({
        method: 'Target.attachedToTarget',
        sessionId: 'root',
        params: { sessionId, targetInfo: { targetId, type: 'page' } },
      });
    }
    const pages = [{ targetId: 'TAB-SIGN-IN' }, { targetId: 'TAB-AGENT' }];
    client.receive({
      id: 1,
      method: 'Page.navigate',
      sessionId: 'session-sign-in',
      params: { url: 'https://app.ledgerline.test/login' },
    });
    expect(multiplexer.inUseFirst(pages)[0]?.targetId).toBe('TAB-SIGN-IN');

    client.receive({
      id: 2,
      method: 'Page.navigate',
      sessionId: 'session-agent',
      params: { url: 'https://app.ledgerline.test/invoices' },
    });

    expect(
      multiplexer.inUseFirst(pages).map(({ targetId }) => targetId),
    ).toEqual(['TAB-AGENT', 'TAB-SIGN-IN']);
  });
});
