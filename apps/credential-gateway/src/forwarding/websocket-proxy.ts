import type { IncomingMessage } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import type { CallUsage } from '../usage/provider-usage.js';
import { createWebSocketUsageReader } from '../usage/websocket-usage.js';
import { createCallStop, type CallEnd } from './call-stop.js';
import { swapCredential } from './credential-swap.js';
import {
  ProviderNoAnswerError,
  type ProviderCallRecord,
} from './http-proxy.js';
import type { ProviderEndpoint } from './provider-endpoint.js';
import {
  answerRecord,
  holdThroughRefusals,
  streamObservedRefusal,
  type AttemptOutcome,
  type ObservedRefusal,
  type ReadAnswer,
} from './refusal-hold.js';

/**
 * A WebSocket, relayed to a provider with the credential swapped on the
 * handshake.
 *
 * **Why Codex needs this.** Measured in a container: Codex opens
 * `GET /v1/responses` with `upgrade: websocket` and puts its credential on
 * that handshake. It ignores `OPENAI_BASE_URL` entirely and is redirected only
 * by its own configuration key. It does fall back to HTTPS after five refused
 * upgrades -- so a gateway without this file would still mediate Codex, seven
 * seconds and six wasted round trips later, on a fallback that is vendor
 * behaviour and can disappear in any release.
 *
 * **Why this relays bytes rather than speaking WebSocket.** The upgrade is one
 * handshake and both ends of it belong to somebody else. The handshake itself
 * is sent with Node's own HTTP client, whose parser hands over the socket on
 * a 101 and, on any other answer, the whole answer however it is framed --
 * a length, chunks, or the connection closing -- so a refusal is read
 * completely and judged before any of it is forwarded, and a rate limit is
 * waited out and the upgrade asked again (`refusal-hold.ts`): it is small and
 * fully known, and the client's socket waits. A refusal inside an open
 * stream is never asked again -- its frames are compressed against the ones
 * before it and the agent is mid-turn -- so it is only recorded. The client's
 * `Sec-WebSocket-Key` is forwarded untouched, so the provider's
 * `Sec-WebSocket-Accept` is computed from the key the client is waiting to see
 * and is valid for it. Terminating the protocol here would mean two
 * handshakes, a frame parser, an extension negotiation to re-run and a
 * dependency, to arrive back at the bytes we already have. What the answers
 * spent is read from a copy of the provider's bytes, after they have gone on
 * to the client (`usage/websocket-usage.ts`), so the relay itself still
 * understands no frame.
 *
 * **The socket may not outlive the token.** A run ends and its container is
 * destroyed; an open connection would otherwise hold a provider stream alive
 * on a token nothing should still be presenting. Admission is a moment, and
 * this is that moment held for as long as the connection lasts.
 */

export async function relayUpgrade(input: {
  readonly incoming: IncomingMessage;
  /** The client socket, already detached from the HTTP server. */
  readonly client: Duplex;
  /** Bytes Node read past the request head. They belong to the provider. */
  readonly head: Buffer;
  readonly provider: string;
  readonly endpoint: ProviderEndpoint;
  readonly credential: string;
  readonly upstreamPath: string;
  /** When the run token dies, and with it this connection. */
  readonly expiresAt: Date;
  /** Bounds the wait for the upgrade's answer, on each try. */
  readonly headersTimeoutMs: number;
  /** The longest the upgrade is held waiting out refusals. */
  readonly holdMs: number;
  /** Aborted on shutdown: a held upgrade forwards its last answer. */
  readonly shutdown: AbortSignal;
  /** A refusal seen on this call; resolves once the control plane took it. */
  readonly onRefusal: (refusal: ObservedRefusal) => Promise<void>;
  /** Wall clock, in milliseconds. */
  readonly now: () => number;
  /** In [0, 1): the backoff's jitter. */
  readonly random: () => number;
  /** Each answer's usage, as it completes, with when it began. */
  readonly onUsage: (
    usage: CallUsage,
    answeredAt: Date,
    completed: boolean,
  ) => void;
}): Promise<ProviderCallRecord> {
  const startedAt = input.now();
  let bytesToProvider = input.head.length;
  let bytesFromProvider = 0;
  const stop = createCallStop({
    expiresAt: input.expiresAt,
    now: input.now,
    shutdown: input.shutdown,
  });

  // Latency is the whole reason an agent opens a WebSocket. Nagle's
  // algorithm holds a small frame back waiting for a larger one that a
  // conversational protocol never sends. `incoming.socket` is the same
  // socket as `client`, typed as what it actually is.
  input.incoming.socket.setNoDelay(true);

  // The client is read from the start, so that a client which leaves while
  // its upgrade is held is seen leaving. A conformant client sends no frame
  // before the 101; anything it does send is kept and goes to the provider,
  // in order, once the upgrade is through.
  let toProvider: Socket | undefined;
  const early: Buffer[] = [];
  input.client.on('data', (chunk: Buffer) => {
    bytesToProvider += chunk.length;
    if (toProvider === undefined) {
      early.push(chunk);
      return;
    }
    if (!toProvider.write(chunk)) input.client.pause();
  });
  input.client.on('close', () => {
    stop.halt('client_gone');
  });

  interface Upgraded {
    readonly response: IncomingMessage;
    readonly socket: Socket;
    readonly upgradeHead: Buffer;
  }

  const attempt = (): Promise<AttemptOutcome<Upgraded>> =>
    new Promise((resolve) => {
      let settled = false;
      const settle = (outcome: AttemptOutcome<Upgraded>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(waitingForUpgrade);
        detach();
        resolve(outcome);
      };
      const pinned = input.endpoint.resolvedAddress;
      const lookup =
        pinned === undefined
          ? undefined
          : (
              _hostname: string,
              options: { readonly all?: boolean },
              callback: (
                err: NodeJS.ErrnoException | null,
                address:
                  | string
                  | readonly {
                      readonly address: string;
                      readonly family: number;
                    }[],
                family?: number,
              ) => void,
            ) => {
              if (options.all === true) {
                callback(null, [
                  { address: pinned.address, family: pinned.family },
                ]);
              } else {
                callback(null, pinned.address, pinned.family);
              }
            };
      // `connection` and `upgrade` stay: on this hop they are the request.
      const upstream = (input.endpoint.secure ? httpsRequest : httpRequest)({
        host: input.endpoint.host,
        port: input.endpoint.port,
        method: 'GET',
        path: input.upstreamPath,
        headers: swapCredential({
          headers: input.incoming.headers,
          endpoint: input.endpoint,
          credential: input.credential,
        }),
        // A connection of its own: an upgraded socket leaves any pool.
        agent: false,
        ...(lookup === undefined ? {} : { lookup: lookup as never }),
      });
      const detach = stop.onHalt(() => {
        upstream.destroy();
      });

      // Whether the provider ever answered the SYN. The message below
      // asserts what happened rather than guessing: a blackholed egress
      // produces no error event at all, and a line blaming the provider
      // would send an operator to the wrong place.
      let connected = false;
      upstream.on('socket', (socket: Socket) => {
        socket.setNoDelay(true);
        // A pooled socket is connected already, and would never say so
        // again: one listener per try on it would only pile up.
        if (!socket.connecting) {
          connected = true;
          return;
        }
        socket.once(input.endpoint.secure ? 'secureConnect' : 'connect', () => {
          connected = true;
        });
      });
      const waitingForUpgrade = setTimeout(() => {
        upstream.destroy(
          new ProviderNoAnswerError(
            connected
              ? `relaying a WebSocket failed: ${input.endpoint.host} accepted the connection and did not answer the upgrade within ${String(input.headersTimeoutMs)}ms`
              : `relaying a WebSocket failed: ${input.endpoint.host} never accepted a connection within ${String(input.headersTimeoutMs)}ms`,
          ),
        );
      }, input.headersTimeoutMs).unref();

      upstream.on('upgrade', (response, socket: Socket, upgradeHead) => {
        settle({ kind: 'done', value: { response, socket, upgradeHead } });
      });
      upstream.on('response', (response: IncomingMessage) => {
        clearTimeout(waitingForUpgrade);
        const at = input.now();
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          bytesFromProvider += chunk.length;
          chunks.push(chunk);
        });
        response.on('end', () => {
          settle({
            kind: 'read',
            answer: {
              status: response.statusCode ?? 502,
              statusMessage: response.statusMessage ?? '',
              headers: response.headers,
              rawHeaders: response.rawHeaders,
              body: Buffer.concat(chunks),
              at,
            },
          });
        });
        response.on('error', (error: unknown) => {
          settle({ kind: 'unanswered', error });
        });
      });
      upstream.on('error', (error: unknown) => {
        settle({ kind: 'unanswered', error });
      });
      upstream.end();
    });

  /** The conversation, once the provider has accepted the upgrade. */
  const relay = (upgraded: Upgraded): Promise<ProviderCallRecord> =>
    new Promise((resolve) => {
      const provider = upgraded.socket;
      let ended: CallEnd | undefined;
      let finished = false;
      const usage = createWebSocketUsageReader({
        onUsage: input.onUsage,
        onRefusal: (refusal) => {
          void input.onRefusal(
            streamObservedRefusal({
              refusal,
              fallbackStatus: 101,
              at: input.now(),
              random: input.random,
            }),
          );
        },
        now: input.now,
      });
      const finish = (failure?: unknown): void => {
        if (finished) return;
        finished = true;
        detach();
        input.client.destroy();
        provider.destroy();
        resolve({
          status: 101,
          bytesToProvider,
          bytesFromProvider,
          durationMs: input.now() - startedAt,
          attempts,
          waitedMs,
          ...(ended === undefined ? {} : { ended }),
          // What we did to the connection is not a fault of the provider's.
          ...(failure === undefined || ended !== undefined ? {} : { failure }),
          ...(usage.unreadable() === undefined
            ? {}
            : { usageUnreadable: usage.unreadable() }),
        });
      };
      const detach = stop.onHalt((why) => {
        ended ??= why;
        finish();
      });
      if (stop.reason() !== undefined) {
        ended = stop.reason();
        finish();
        return;
      }

      // The provider's answer to the upgrade, as it came, then whatever it
      // sent after it: a provider that accepts an upgrade says so to the
      // agent in its own words rather than in ours.
      const answer = Buffer.concat([
        headOf(upgraded.response),
        upgraded.upgradeHead,
      ]);
      bytesFromProvider += answer.length;
      input.client.write(answer);
      usage.write(answer);

      toProvider = provider;
      // Whatever Node read past the request head, then anything the client
      // sent while its upgrade was held. Empty is the ordinary case.
      provider.write(input.head);
      for (const chunk of early.splice(0)) provider.write(chunk);

      // Each direction respects the other's backpressure. A tool result is
      // whatever size the agent made it, and a relay that wrote regardless
      // would buffer the difference between a fast provider and a slow
      // container in this process's memory.
      provider.on('data', (chunk: Buffer) => {
        bytesFromProvider += chunk.length;
        if (!input.client.write(chunk)) provider.pause();
        usage.write(chunk);
      });
      input.client.on('drain', () => {
        provider.resume();
      });
      provider.on('drain', () => {
        input.client.resume();
      });

      // Either side ending or failing ends the conversation: there is no
      // half of a WebSocket worth keeping open once the other half has gone.
      provider.on('end', () => {
        finish();
      });
      provider.on('error', (cause: unknown) => {
        finish(cause);
      });
      // A clean close is how every relayed conversation ends -- the agent
      // finishes its turn and hangs up -- so it carries no label. Only a
      // client that broke gets one, and it is not the provider's fault
      // either way.
      input.client.on('end', () => {
        finish();
      });
      input.client.on('error', (cause: unknown) => {
        ended ??= 'client_gone';
        finish(cause);
      });
    });

  let attempts = 0;
  let waitedMs = 0;
  try {
    const held = await holdThroughRefusals<Upgraded>({
      provider: input.provider,
      stop,
      holdMs: input.holdMs,
      now: input.now,
      random: input.random,
      onRefusal: input.onRefusal,
      attempt: () => attempt(),
      // The upgrade has no body: everything to ask again with is at hand.
      readyToAskAgain: () => Promise.resolve(),
    });
    attempts = held.attempts;
    waitedMs = held.waitedMs;
    const ended = stop.reason();

    if (held.kind === 'done') return await relay(held.value);

    if (held.kind === 'answer') {
      // A refusal always answers: the provider's own, untouched, then the
      // socket is closed. An upgrade neither accepted nor closed is one the
      // agent waits on until its own timeout.
      if (held.ended !== 'client_gone' && ended !== 'client_gone') {
        input.client.end(answerOf(held.answer));
      }
      return {
        status: held.answer.status,
        bytesToProvider,
        bytesFromProvider,
        durationMs: input.now() - startedAt,
        attempts,
        waitedMs,
        ...answerRecord(held, ended ?? held.ended),
      };
    }

    input.client.destroy();
    return {
      status: 'failed',
      bytesToProvider,
      bytesFromProvider,
      durationMs: input.now() - startedAt,
      attempts,
      waitedMs,
      ...(ended === undefined
        ? { failure: held.error }
        : // What we did to the connection is not a fault of the provider's.
          { ended }),
    };
  } finally {
    stop.dispose();
  }
}

/** A response's status line and headers, as they came. */
function headOf(response: {
  readonly statusCode?: number | undefined;
  readonly statusMessage?: string | undefined;
  readonly httpVersion: string;
  readonly rawHeaders: readonly string[];
}): Buffer {
  const lines = [
    `HTTP/${response.httpVersion} ${String(response.statusCode)} ${response.statusMessage ?? ''}`,
  ];
  for (let index = 0; index + 1 < response.rawHeaders.length; index += 2) {
    lines.push(
      `${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`,
    );
  }
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
}

/**
 * A refusal of the upgrade, as the provider sent it. Its body was read
 * through Node's parser, so one that came in chunks is chunked again -- as
 * one chunk -- under the provider's own headers.
 */
function answerOf(answer: ReadAnswer): Buffer {
  const head = headOf({
    statusCode: answer.status,
    statusMessage: answer.statusMessage,
    httpVersion: '1.1',
    rawHeaders: answer.rawHeaders,
  });
  const chunked = /chunked/i.test(
    String(answer.headers['transfer-encoding'] ?? ''),
  );
  if (!chunked) return Buffer.concat([head, answer.body]);
  return Buffer.concat([
    head,
    ...(answer.body.length === 0
      ? []
      : [
          Buffer.from(`${answer.body.length.toString(16)}\r\n`, 'latin1'),
          answer.body,
          Buffer.from('\r\n', 'latin1'),
        ]),
    Buffer.from('0\r\n\r\n', 'latin1'),
  ]);
}
