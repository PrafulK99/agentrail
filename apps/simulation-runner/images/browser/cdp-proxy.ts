// Copyright 2025 Kernel, Inc. (kernel/kernel-images at 06f5f9f, server/lib/devtoolsproxy/)
// Copyright 2026 AETERNUS INC
//
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. You may obtain a copy
// of the License at http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
// WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
// License for the specific language governing permissions and limitations
// under the License.
//
// Changed from Kernel's: Kernel's proxy is Go and sits in front of Chromium's
// debugging port; this one is TypeScript, holds Chromium's debugging pipe
// instead, so no port exists to go around it, and serves the one CDP
// endpoint itself with a WebSocket server written here. The control-method
// list is Kernel's (cdpparams.go:40-79); the reductions keep Kernel's rule
// that an argument which can carry a secret becomes a length or a count, but
// keep a navigation's URL as sent (runtime LLD 6.1).

/**
 * The browser container's CDP proxy (runtime LLD 6.1).
 *
 * Starts Chromium with its debugging connection on a pipe (fds 3 and 4) and
 * no port, and is from then on the only way into the browser: it serves
 * `/json/version`, `/json/list` and the WebSocket endpoints on port 9222,
 * gives each client a session of its own over the one pipe, and writes one
 * line per browser-control command to `/browser/cdp-commands.jsonl`. Its
 * first line on stdout says it is listening, once Chromium has answered over
 * the pipe; the runner waits for that line.
 *
 * Node runs this file directly and it imports no package (the driver's rule).
 * Anything this file does not name ends the process, with the reason on
 * stderr, and the runner reads the browser as having stopped.
 */

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { Duplex, Readable, Writable } from 'node:stream';

const PORT = 9222;
const COMMAND_LOG = '/browser/cdp-commands.jsonl';
/** RFC 6455 section 1.3: appended to the client's key before hashing. */
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// --- The WebSocket server, by hand (RFC 6455) --------------------------------

/** `Sec-WebSocket-Accept` for a client's `Sec-WebSocket-Key` (section 4.2.2). */
export function acceptKey(key: string): string {
  return createHash('sha1')
    .update(key + WEBSOCKET_GUID)
    .digest('base64');
}

/** What one or more read bytes amounted to, in order. */
export type FrameEvent =
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'ping'; readonly payload: Buffer }
  | { readonly kind: 'close'; readonly code: number | undefined }
  /** The connection must close with this code (section 7.4.1). */
  | { readonly kind: 'fail'; readonly code: number; readonly reason: string };

/**
 * Reads a client's frames: buffered until whole, unmasked, fragments joined,
 * control frames handled between them (sections 5.2-5.5). Once it has
 * failed, it reads nothing more.
 */
export function createFrameReader(): { feed(chunk: Buffer): FrameEvent[] } {
  let buffered = Buffer.alloc(0);
  let fragments: Buffer[] | undefined;
  let failed = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });

  const fail = (code: number, reason: string): FrameEvent[] => {
    failed = true;
    return [{ kind: 'fail', code, reason }];
  };

  return {
    feed(chunk) {
      if (failed) return [];
      buffered = Buffer.concat([buffered, chunk]);
      const events: FrameEvent[] = [];
      for (;;) {
        if (buffered.length < 2) return events;
        const first = buffered[0] ?? 0;
        const second = buffered[1] ?? 0;
        const fin = (first & 0x80) !== 0;
        const opcode = first & 0x0f;
        const masked = (second & 0x80) !== 0;
        let length = second & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffered.length < 4) return events;
          length = buffered.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffered.length < 10) return events;
          const long = buffered.readBigUInt64BE(2);
          if (long > BigInt(Number.MAX_SAFE_INTEGER)) {
            return [...events, ...fail(1009, 'a frame too long to address')];
          }
          length = Number(long);
          offset = 10;
        }
        if (!masked) {
          return [...events, ...fail(1002, 'a client frame without a mask')];
        }
        if (buffered.length < offset + 4 + length) return events;
        const mask = buffered.subarray(offset, offset + 4);
        const payload = Buffer.from(
          buffered.subarray(offset + 4, offset + 4 + length),
        );
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
        }
        buffered = buffered.subarray(offset + 4 + length);

        if (opcode >= 0x8) {
          if (!fin || length > 125) {
            return [
              ...events,
              ...fail(1002, 'a fragmented or long control frame'),
            ];
          }
          if (opcode === 0x9) events.push({ kind: 'ping', payload });
          else if (opcode === 0x8) {
            events.push({
              kind: 'close',
              code: payload.length >= 2 ? payload.readUInt16BE(0) : undefined,
            });
            failed = true;
            return events;
          } else if (opcode !== 0xa) {
            return [
              ...events,
              ...fail(1002, `an unknown control opcode ${String(opcode)}`),
            ];
          }
          continue;
        }
        if (opcode === 0x2) {
          return [...events, ...fail(1003, 'a binary message: CDP is text')];
        }
        if (opcode === 0x1) {
          if (fragments !== undefined) {
            return [
              ...events,
              ...fail(1002, 'a new message inside a fragmented one'),
            ];
          }
          fragments = [payload];
        } else if (opcode === 0x0) {
          if (fragments === undefined) {
            return [
              ...events,
              ...fail(1002, 'a continuation with no message started'),
            ];
          }
          fragments.push(payload);
        } else {
          return [
            ...events,
            ...fail(1002, `an unknown opcode ${String(opcode)}`),
          ];
        }
        if (fin) {
          const whole = Buffer.concat(fragments);
          fragments = undefined;
          let text: string;
          try {
            text = decoder.decode(whole);
          } catch (error: unknown) {
            if (error instanceof TypeError) {
              return [...events, ...fail(1007, 'a message that is not UTF-8')];
            }
            throw error;
          }
          events.push({ kind: 'message', text });
        }
      }
    },
  };
}

/** One unfragmented, unmasked server frame (section 5.2): text, pong or close. */
export function encodeFrame(opcode: 0x1 | 0x8 | 0xa, payload: Buffer): Buffer {
  const length = payload.length;
  let head: Buffer;
  if (length <= 125) {
    head = Buffer.from([0x80 | opcode, length]);
  } else if (length <= 0xffff) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([head, payload]);
}

/** A control frame's payload holds 125 bytes: the code, then the reason. */
const MAX_CLOSE_REASON_BYTES = 123;

function closeFrame(code: number, reason: string): Buffer {
  // Cut by characters, so the reason stays valid UTF-8 (RFC 6455, 5.5.1).
  let kept = reason;
  while (Buffer.byteLength(kept) > MAX_CLOSE_REASON_BYTES) {
    kept = kept.slice(0, -1);
  }
  const payload = Buffer.alloc(2 + Buffer.byteLength(kept));
  payload.writeUInt16BE(code, 0);
  payload.write(kept, 2);
  return encodeFrame(0x8, payload);
}

// --- The command log (Kernel's control list) ---------------------------------

/**
 * Kernel's list of browser-control methods (cdpparams.go:40-79): a method is
 * logged if and only if it is here.
 */
export const CONTROL_METHODS: ReadonlySet<string> = new Set([
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Input.imeSetComposition',
  'Input.dispatchTouchEvent',
  'Input.dispatchDragEvent',
  'Input.cancelDragging',
  'Input.emulateTouchFromMouseEvent',
  'Input.synthesizePinchGesture',
  'Input.synthesizeScrollGesture',
  'Input.synthesizeTapGesture',
  'DOM.setFileInputFiles',
  'DOM.focus',
  'DOM.scrollIntoViewIfNeeded',
  'Page.bringToFront',
  'Page.captureScreenshot',
  'Page.captureSnapshot',
  'Page.handleJavaScriptDialog',
  'Page.navigate',
  'Page.navigateToHistoryEntry',
  'Page.reload',
  'Page.printToPDF',
  'Page.startScreencast',
  'Page.stopScreencast',
  'Page.stopLoading',
  'Page.close',
  'Page.setWebLifecycleState',
  'Target.activateTarget',
  'Target.closeTarget',
  'Target.createTarget',
  'Target.createBrowserContext',
  'Target.disposeBrowserContext',
  'Target.openDevTools',
  'Browser.cancelDownload',
  'Browser.close',
  'Browser.setWindowBounds',
  'Browser.setContentsSize',
  'Autofill.trigger',
]);

type Params = Readonly<Record<string, unknown>>;

const textLength = (value: unknown): number =>
  typeof value === 'string' ? [...value].length : 0;

const countOf = (value: unknown): number =>
  Array.isArray(value) ? value.length : 0;

function without(
  params: Params,
  names: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).filter(([name]) => !names.includes(name)),
  );
}

/**
 * A command's parameters as the log keeps them: typed and composed text as
 * its length, files as a count, autofill data as which kind it was, and
 * everything else as sent. A key event loses every field that names the
 * character (Kernel's rule: `code`, the key codes and a one-character `key`
 * name it as surely as `text` does); a named key such as `Enter` is kept.
 */
export function reduceParams(method: string, params: Params): Params {
  switch (method) {
    case 'Input.insertText':
    case 'Input.imeSetComposition':
      return {
        ...without(params, ['text']),
        textLength: textLength(params.text),
      };
    case 'Input.dispatchKeyEvent': {
      const key =
        typeof params.key === 'string' && [...params.key].length > 1
          ? params.key
          : undefined;
      return {
        ...without(params, [
          'text',
          'unmodifiedText',
          'key',
          'code',
          'keyIdentifier',
          'windowsVirtualKeyCode',
          'nativeVirtualKeyCode',
        ]),
        ...(key === undefined ? {} : { key }),
        textLength: textLength(params.text),
      };
    }
    case 'Page.handleJavaScriptDialog':
      return {
        ...without(params, ['promptText']),
        promptTextLength: textLength(params.promptText),
      };
    case 'DOM.setFileInputFiles':
      return {
        ...without(params, ['files']),
        fileCount: countOf(params.files),
      };
    case 'Input.dispatchDragEvent': {
      const data = (params.data ?? {}) as Params;
      return {
        ...without(params, ['data']),
        dragItemCount: countOf(data.items),
        dragFileCount: countOf(data.files),
      };
    }
    case 'Page.printToPDF':
      return {
        ...without(params, ['headerTemplate', 'footerTemplate']),
        headerTemplateLength: textLength(params.headerTemplate),
        footerTemplateLength: textLength(params.footerTemplate),
      };
    case 'Autofill.trigger':
      return {
        ...without(params, ['card', 'address']),
        mode:
          params.card != null
            ? 'card'
            : params.address != null
              ? 'address'
              : null,
      };
    default:
      return params;
  }
}

// --- Several clients over one pipe -------------------------------------------

/** A CDP message as it crosses the pipe or a client's socket. */
export interface CdpMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Params;
  readonly sessionId?: string;
  readonly result?: Params;
  readonly error?: Params;
}

/** One client connection, as the multiplexer sees it. */
export interface ClientEnd {
  send(message: CdpMessage): void;
  close(code: number, reason: string): void;
}

/** The endpoint a client connected to: the browser, or one page. */
export type Endpoint =
  | { readonly kind: 'browser' }
  | { readonly kind: 'page'; readonly targetId: string };

interface Client {
  readonly number: number;
  readonly end: ClientEnd;
  root: string | undefined;
  readonly sessions: Set<string>;
  /** What it sent before its root session was attached. */
  readonly waiting: CdpMessage[];
}

type Pending =
  | { readonly kind: 'client'; readonly client: Client; readonly id: number }
  | { readonly kind: 'own'; readonly answered: (message: CdpMessage) => void };

/** Chromium's own words for a session that does not exist. */
const UNKNOWN_SESSION = {
  code: -32001,
  message: 'Session with given id not found.',
};

/**
 * Gives each client a connection of its own inside the one pipe: its own
 * root session, its ids renumbered across the pipe and restored on the way
 * back, and the events of the sessions it owns (runtime LLD 6.1).
 */
export function createMultiplexer(options: {
  readonly toPipe: (message: CdpMessage) => void;
  readonly logCommand: (line: Record<string, unknown>) => void;
  readonly now: () => Date;
}) {
  let nextPipeId = 1;
  let nextClient = 1;
  let seq = 0;
  const pending = new Map<number, Pending>();
  const owners = new Map<string, Client>();
  const clients = new Set<Client>();
  /** The page each session is attached to. */
  const targetOf = new Map<string, string>();
  /**
   * When a control command last acted on each page: the tab in use is the
   * one last driven -- by Playwright MCP, the sign-in or the simulated user.
   */
  const lastDriven = new Map<string, number>();

  const send = (message: Omit<CdpMessage, 'id'>, to: Pending): void => {
    const id = nextPipeId;
    nextPipeId += 1;
    pending.set(id, to);
    options.toPipe({ ...message, id });
  };

  const call = (
    method: string,
    params: Params,
    sessionId?: string,
  ): Promise<CdpMessage> =>
    new Promise((answered) => {
      send(
        { method, params, ...(sessionId === undefined ? {} : { sessionId }) },
        { kind: 'own', answered },
      );
    });

  /**
   * A child session Chromium attached for a client is that client's, and its
   * page is noted; one detached is no one's.
   */
  const noteSessions = (client: Client, message: CdpMessage): void => {
    const child = message.params?.sessionId;
    if (typeof child !== 'string') return;
    if (message.method === 'Target.attachedToTarget') {
      client.sessions.add(child);
      owners.set(child, client);
      const info = message.params?.targetInfo as
        { readonly targetId?: unknown } | undefined;
      if (typeof info?.targetId === 'string')
        targetOf.set(child, info.targetId);
    } else if (message.method === 'Target.detachedFromTarget') {
      client.sessions.delete(child);
      owners.delete(child);
      targetOf.delete(child);
    }
  };

  const forward = (client: Client, message: CdpMessage): void => {
    if (typeof message.id !== 'number' || typeof message.method !== 'string') {
      client.end.close(1002, 'a CDP command needs a numeric id and a method');
      return;
    }
    if (
      message.sessionId !== undefined &&
      !client.sessions.has(message.sessionId)
    ) {
      client.end.send({ id: message.id, error: UNKNOWN_SESSION });
      return;
    }
    const sessionId = message.sessionId ?? client.root;
    if (CONTROL_METHODS.has(message.method)) {
      seq += 1;
      const driven =
        sessionId === undefined ? undefined : targetOf.get(sessionId);
      if (driven !== undefined) lastDriven.set(driven, seq);
      options.logCommand({
        seq,
        t: options.now().toISOString(),
        connection: client.number,
        sessionId: message.sessionId ?? null,
        id: message.id,
        method: message.method,
        params: reduceParams(message.method, message.params ?? {}),
      });
    }
    send(
      {
        method: message.method,
        params: message.params ?? {},
        ...(sessionId === undefined ? {} : { sessionId }),
      },
      { kind: 'client', client, id: message.id },
    );
  };

  return {
    /** Sends a command of the proxy's own, answered once. */
    call,

    /**
     * The pages, the one a control command last acted on first, then those
     * none has, in the order given: `/json/list`'s order, as Chromium's own
     * list puts the most recently used first.
     */
    inUseFirst<Page extends Readonly<Record<string, unknown>>>(
      pages: readonly Page[],
    ): Page[] {
      const at = (page: Page): number =>
        typeof page.targetId === 'string'
          ? (lastDriven.get(page.targetId) ?? 0)
          : 0;
      return [...pages].sort((a, b) => at(b) - at(a));
    },

    /** A client connected: attach its root session, then pass its messages. */
    connect(
      end: ClientEnd,
      endpoint: Endpoint,
    ): {
      receive(message: CdpMessage): void;
      leave(): void;
    } {
      const client: Client = {
        number: nextClient,
        end,
        root: undefined,
        sessions: new Set(),
        waiting: [],
      };
      nextClient += 1;
      clients.add(client);
      const attach =
        endpoint.kind === 'browser'
          ? call('Target.attachToBrowserTarget', {})
          : call('Target.attachToTarget', {
              targetId: endpoint.targetId,
              flatten: true,
            });
      void attach.then((answer) => {
        if (!clients.has(client)) {
          const sessionId = answer.result?.sessionId;
          if (typeof sessionId === 'string') {
            void call('Target.detachFromTarget', { sessionId });
          }
          return;
        }
        const sessionId = answer.result?.sessionId;
        if (typeof sessionId !== 'string') {
          end.close(
            1011,
            `the browser refused the session: ${JSON.stringify(answer.error ?? null)}`,
          );
          clients.delete(client);
          return;
        }
        client.root = sessionId;
        client.sessions.add(sessionId);
        owners.set(sessionId, client);
        if (endpoint.kind === 'page')
          targetOf.set(sessionId, endpoint.targetId);
        for (const message of client.waiting.splice(0))
          forward(client, message);
      });
      return {
        receive(message) {
          if (client.root === undefined) client.waiting.push(message);
          else forward(client, message);
        },
        leave() {
          clients.delete(client);
          for (const sessionId of client.sessions) owners.delete(sessionId);
          for (const [id, waiting] of pending) {
            if (waiting.kind === 'client' && waiting.client === client)
              pending.delete(id);
          }
          if (client.root !== undefined) {
            void call('Target.detachFromTarget', { sessionId: client.root });
          }
        },
      };
    },

    /** A message from Chromium. */
    fromPipe(message: CdpMessage): void {
      if (typeof message.id === 'number') {
        const waiting = pending.get(message.id);
        if (waiting === undefined) return;
        pending.delete(message.id);
        if (waiting.kind === 'own') {
          waiting.answered(message);
          return;
        }
        // `id` is the pipe's own, replaced by the client's below.
        const { sessionId, ...rest } = message;
        waiting.client.end.send({
          ...rest,
          id: waiting.id,
          ...(sessionId === undefined || sessionId === waiting.client.root
            ? {}
            : { sessionId }),
        });
        return;
      }
      if (message.sessionId === undefined) return;
      const client = owners.get(message.sessionId);
      if (client === undefined) return;
      noteSessions(client, message);
      const { sessionId, ...rest } = message;
      client.end.send(sessionId === client.root ? rest : message);
    },

    /** Chromium is gone: every client is told, with 1011. */
    pipeClosed(): void {
      for (const client of clients)
        client.end.close(1011, 'the browser exited');
      clients.clear();
    },
  };
}

/** Splits Chromium's fd 4 stream on NUL, one JSON message each. */
export function createPipeReader(
  onMessage: (message: CdpMessage) => void,
): (chunk: Buffer) => void {
  let buffered = Buffer.alloc(0);
  return (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (let end = buffered.indexOf(0); end !== -1; end = buffered.indexOf(0)) {
      onMessage(
        JSON.parse(buffered.subarray(0, end).toString('utf8')) as CdpMessage,
      );
      buffered = buffered.subarray(end + 1);
    }
  };
}

// --- The process -------------------------------------------------------------

function upgradeRefusal(request: IncomingMessage): string | undefined {
  if (request.method !== 'GET') return 'not a GET';
  if (request.headers.upgrade?.toLowerCase() !== 'websocket')
    return 'no Upgrade: websocket';
  const connection = (request.headers.connection ?? '')
    .toLowerCase()
    .split(/,\s*/);
  if (!connection.includes('upgrade')) return 'no Connection: Upgrade';
  if (request.headers['sec-websocket-version'] !== '13')
    return 'not WebSocket version 13';
  if (typeof request.headers['sec-websocket-key'] !== 'string')
    return 'no Sec-WebSocket-Key';
  return undefined;
}

function endpointOf(path: string, browserId: string): Endpoint | undefined {
  if (path === `/devtools/browser/${browserId}`) return { kind: 'browser' };
  const page = /^\/devtools\/page\/([^/?]+)$/.exec(path);
  return page?.[1] === undefined
    ? undefined
    : { kind: 'page', targetId: page[1] };
}

async function main(): Promise<void> {
  const [chromium, ...flags] = process.argv.slice(2);
  if (chromium === undefined) {
    throw new Error('usage: cdp-proxy.ts <chromium> [chromium flags...]');
  }
  const browserId = randomUUID();
  const log = createWriteStream(COMMAND_LOG, { flags: 'a' });

  const child = spawn(
    chromium,
    [
      '--remote-debugging-pipe',
      '--disable-blink-features=AutomationControlled',
      ...flags,
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] },
  );
  const toChromium = child.stdio[3] as Writable;
  const fromChromium = child.stdio[4] as Readable;

  const multiplexer = createMultiplexer({
    toPipe: (message) => {
      toChromium.write(`${JSON.stringify(message)}\0`);
    },
    logCommand: (line) => {
      log.write(`${JSON.stringify(line)}\n`);
    },
    now: () => new Date(),
  });
  fromChromium.on(
    'data',
    createPipeReader((message) => multiplexer.fromPipe(message)),
  );

  // A stop asked for closes Chromium first; Chromium ending on its own is
  // the browser stopping under the run.
  let stopping = false;
  child.on('exit', (code, signal) => {
    multiplexer.pipeClosed();
    if (!stopping) {
      process.stderr.write(
        `Chromium exited (${signal ?? `code ${String(code)}`})\n`,
      );
    }
    log.end(() => process.exit(stopping ? 0 : 1));
  });

  const version = await multiplexer.call('Browser.getVersion', {});
  if (version.result === undefined) {
    throw new Error(
      `Chromium did not answer Browser.getVersion: ${JSON.stringify(version.error)}`,
    );
  }

  const server = createServer((request, response) => {
    // The address the client used, as Chromium answers: the browser is a
    // container of its own, so its clients reach it at its run address.
    const host = request.headers.host ?? `127.0.0.1:${String(PORT)}`;
    const path = (request.url ?? '/').split('?')[0];
    const json = (body: unknown): void => {
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=UTF-8',
      });
      response.end(JSON.stringify(body));
    };
    if (path === '/json/version' || path === '/json/version/') {
      json({
        Browser: version.result?.product,
        'Protocol-Version': version.result?.protocolVersion,
        'User-Agent': version.result?.userAgent,
        'V8-Version': version.result?.jsVersion,
        'WebKit-Version': version.result?.revision,
        webSocketDebuggerUrl: `ws://${host}/devtools/browser/${browserId}`,
      });
    } else if (
      path === '/json/list' ||
      path === '/json' ||
      path === '/json/list/'
    ) {
      void multiplexer.call('Target.getTargets', {}).then((answer) => {
        const targets = (answer.result?.targetInfos ?? []) as readonly Record<
          string,
          unknown
        >[];
        json(
          multiplexer
            .inUseFirst(targets.filter((target) => target.type === 'page'))
            .map((target) => ({
              description: '',
              id: target.targetId,
              title: target.title,
              type: target.type,
              url: target.url,
              webSocketDebuggerUrl: `ws://${host}/devtools/page/${String(target.targetId)}`,
            })),
        );
      });
    } else {
      response.writeHead(404).end();
    }
  });

  server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
    const refusal = upgradeRefusal(request);
    const endpoint = endpointOf(
      (request.url ?? '').split('?')[0] ?? '',
      browserId,
    );
    if (refusal !== undefined || endpoint === undefined) {
      socket.end(
        `HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n${refusal ?? 'no such endpoint'}`,
      );
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(String(request.headers['sec-websocket-key']))}\r\n\r\n`,
    );
    let open = true;
    const end: ClientEnd = {
      send: (message) => {
        if (open)
          socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(message))));
      },
      close: (code, reason) => {
        if (!open) return;
        open = false;
        socket.end(closeFrame(code, reason));
      },
    };
    const connection = multiplexer.connect(end, endpoint);
    const reader = createFrameReader();
    socket.on('data', (chunk: Buffer) => {
      for (const event of reader.feed(chunk)) {
        if (event.kind === 'message') {
          let message: CdpMessage;
          try {
            message = JSON.parse(event.text) as CdpMessage;
          } catch (error: unknown) {
            if (error instanceof SyntaxError) {
              end.close(1007, 'a message that is not JSON');
              return;
            }
            throw error;
          }
          connection.receive(message);
        } else if (event.kind === 'ping') {
          if (open) socket.write(encodeFrame(0xa, event.payload));
        } else if (event.kind === 'close') {
          end.close(event.code ?? 1000, '');
        } else {
          end.close(event.code, event.reason);
        }
      }
    });
    socket.on('close', () => {
      open = false;
      connection.leave();
    });
    // A client that drops its socket mid-write is a client leaving.
    socket.on('error', () => {
      socket.destroy();
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    process.stdout.write(
      `${JSON.stringify({ type: 'listening', port: PORT, browser: version.result?.product })}\n`,
    );
  });

  process.on('SIGTERM', () => {
    stopping = true;
    // Chromium is closed first, so the pages' last events reach the
    // recorder; its exit ends this process once the log is flushed.
    void multiplexer.call('Browser.close', {});
  });
}

if (import.meta.main) {
  await main();
}
