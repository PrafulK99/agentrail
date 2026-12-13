import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

import {
  createStreamUsageReader,
  type StreamUsageReader,
} from '../usage/sse-usage.js';
import type { CallUsage } from '../usage/provider-usage.js';
import { createCallStop, type CallEnd } from './call-stop.js';
import { swapCredential } from './credential-swap.js';
import {
  headerRetryWaitMs,
  mayBeRefusal,
  type RefusalReason,
} from './provider-refusal.js';
import type { ProviderEndpoint } from './provider-endpoint.js';
import {
  answerRecord,
  holdThroughRefusals,
  streamObservedRefusal,
  type AttemptOutcome,
  type ObservedRefusal,
} from './refusal-hold.js';

/**
 * An ordinary request, forwarded to a provider with the credential swapped.
 *
 * **Nothing here holds back or changes a body.** Bodies are streamed through
 * in both directions and counted, never buffered. That is not only memory
 * discipline: a measured Claude Code request carries 82 KB of system prompt
 * and tool definitions on every turn, and the answer arrives as compressed
 * server-sent events over minutes. Holding either would change the timing of
 * the thing we exist to measure. What the answer spent is read from a copy of
 * it, beside the forward and after each chunk has gone (`usage/sse-usage.ts`).
 *
 * **The exception is a provider's refusal** (`refusal-hold.ts`): an answer
 * whose status could be a rate limit, an overload or an empty balance is read
 * whole before any of it is forwarded, so that a rate limit can be waited out
 * and the request asked again in place. For that, the request's body is kept
 * as it streams to the first try. The answer finally forwarded -- the one
 * after the wait, or the last refusal -- goes untouched.
 *
 * It never rejects. A provider that will not answer is this call's failure and
 * this call's log line, not a fault the process has to survive, and one run's
 * provider trouble can never reach another run.
 */

/** A provider that did not answer a forwarded call in time. */
export class ProviderNoAnswerError extends Error {
  override readonly name = 'ProviderNoAnswerError';
}

/** What one call did, as its log line records it. */
export interface ProviderCallRecord {
  /** The provider's own status, or `failed` when it never gave one. */
  readonly status: number | 'failed';
  readonly bytesToProvider: number;
  readonly bytesFromProvider: number;
  readonly durationMs: number;
  /**
   * Why the call ended, when what ended it was not the provider.
   *
   * **A fact we hold outranks one we infer.** Tearing down the upstream makes
   * it emit `ECONNRESET`, which is indistinguishable from a provider dropping
   * the connection -- so a call cut short because the container went away, or
   * because its token expired, would otherwise be recorded as the provider
   * failing. An operator reading this call's log line has to be able to tell
   * a provider outage from a run that was cancelled at its budget.
   */
  readonly ended?: CallEnd | 'shutdown';
  /** How many times the provider was asked: more than one after a wait. */
  readonly attempts: number;
  /** How long the call was held waiting out refusals, in milliseconds. */
  readonly waitedMs: number;
  /**
   * The answer the client got (or would have, had it stayed) was a refusal:
   * `final` for no credit or quota, else a rate limit or an overload the
   * gateway stopped waiting out.
   */
  readonly refusal?: {
    readonly reason: RefusalReason;
    readonly final: boolean;
  };
  /** A refusal was forwarded before the control plane had taken it. */
  readonly refusalUnacknowledged?: true;
  /** Present only when the call failed on our side of the provider. */
  readonly failure?: unknown;
  /**
   * What the call spent, read from its answer: the last usage it gave. Absent
   * when it gave none. A WebSocket reports each answer as it completes instead.
   */
  readonly usage?: CallUsage;
  /** Why what the call spent could not be read, when it could not. */
  readonly usageUnreadable?: unknown;
  /**
   * With `usage`: when the provider began this answer -- the headers of the
   * try that was answered -- and whether its own end of the answer arrived.
   */
  readonly answeredAt?: Date;
  readonly completed?: boolean;
}

/**
 * Headers that describe one connection and mean nothing on the next one. The
 * hop between a container and us is not the hop between us and a provider,
 * and Node opens and manages the second one itself.
 */
const HOP_BY_HOP: readonly string[] = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

export async function forwardRequest(input: {
  readonly incoming: IncomingMessage;
  readonly outgoing: ServerResponse;
  readonly provider: string;
  readonly endpoint: ProviderEndpoint;
  readonly credential: string;
  readonly upstreamPath: string;
  /**
   * When the run token dies, and with it this call. A response legitimately
   * streams for minutes, so the body is not bounded by a timeout -- but it is
   * bounded by the run it belongs to. An orphaned container outlives the
   * runner that would have stopped it, and this is what ends its spending.
   */
  readonly expiresAt: Date;
  /** Bounds the wait for headers, on each try. It does not bound the body. */
  readonly headersTimeoutMs: number;
  /** The longest this call is held waiting out refusals. */
  readonly holdMs: number;
  /** Aborted on shutdown: a held call forwards its last answer. */
  readonly shutdown: AbortSignal;
  /** A refusal seen on this call; resolves once the control plane took it. */
  readonly onRefusal: (refusal: ObservedRefusal) => Promise<void>;
  /** Wall clock, in milliseconds. */
  readonly now: () => number;
  /** In [0, 1): the backoff's jitter. */
  readonly random: () => number;
}): Promise<ProviderCallRecord> {
  const startedAt = input.now();
  let bytesToProvider = 0;
  let bytesFromProvider = 0;
  /** Set once an answer is on its way to the client in full. */
  let answered = false;
  const stop = createCallStop({
    expiresAt: input.expiresAt,
    now: input.now,
    shutdown: input.shutdown,
  });

  // The request's body, kept as it streams to the first try so that a
  // refused request can be asked again. Dropped once an answer streams.
  let kept: Buffer[] | undefined = [];
  const bodyRead = new Promise<void>((resolve) => {
    input.incoming.on('end', resolve);
  });
  input.incoming.on('data', (chunk: Buffer) => {
    bytesToProvider += chunk.length;
    kept?.push(chunk);
  });

  // The container died, or the agent abandoned its own request. Holding the
  // provider connection open spends a run's money on an answer nobody is
  // listening for -- and the teardown is ours, so it is recorded as ours
  // rather than as the provider dropping us.
  input.outgoing.on('close', () => {
    if (!answered) stop.halt('client_gone');
  });

  type Streamed = {
    readonly status: number | 'failed';
    readonly failure?: unknown;
    /** The copy read for usage, and when the provider began answering. */
    readonly stream?: {
      readonly reader: StreamUsageReader;
      readonly answeredAt: number;
    };
  };

  const attempt = (first: boolean): Promise<AttemptOutcome<Streamed>> =>
    new Promise((resolve) => {
      let settled = false;
      let streaming = false;
      let stream: Streamed['stream'];
      const settle = (outcome: AttemptOutcome<Streamed>): void => {
        if (settled) return;
        settled = true;
        if (outcome.kind === 'done') answered = true;
        clearTimeout(waitingForHeaders);
        detach();
        resolve(outcome);
      };

      const headers = swapCredential({
        headers: input.incoming.headers,
        endpoint: input.endpoint,
        credential: input.credential,
      });
      for (const name of HOP_BY_HOP) delete headers[name];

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
      const upstream = (input.endpoint.secure ? httpsRequest : httpRequest)({
        host: input.endpoint.host,
        port: input.endpoint.port,
        method: input.incoming.method,
        path: input.upstreamPath,
        headers,
        ...(lookup === undefined ? {} : { lookup: lookup as never }),
      });

      // What the call's end does to a try in flight. Destroying the upstream
      // reaches the response's error handler, which destroys the client's
      // side too; a token that dies mid-stream ends the call at once.
      const detach = stop.onHalt((why) => {
        upstream.destroy();
        if (why === 'token_expired' && streaming) {
          settle({
            kind: 'done',
            value: { status: 'failed', ...(stream && { stream }) },
          });
        }
      });

      // Whether the provider ever answered the SYN. Without it the message
      // below asserts something this code never established: a blackholed
      // egress -- a security group, a route -- produces no `error` event at
      // all, and every run in the deployment would fail with a line saying
      // the provider took the connection and went quiet, pointing the
      // investigation at them rather than at us. A fact we hold outranks one
      // we infer.
      let connected = false;
      upstream.on('socket', (socket) => {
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

      const waitingForHeaders = setTimeout(() => {
        upstream.destroy(
          new ProviderNoAnswerError(
            connected
              ? `forwarding a call failed: ${input.endpoint.host} accepted the connection and sent no headers within ${String(input.headersTimeoutMs)}ms`
              : `forwarding a call failed: ${input.endpoint.host} never accepted a connection within ${String(input.headersTimeoutMs)}ms`,
          ),
        );
      }, input.headersTimeoutMs).unref();

      upstream.on('response', (response: IncomingMessage) => {
        clearTimeout(waitingForHeaders);
        const status = response.statusCode ?? 502;
        const at = input.now();
        response.on('data', (chunk: Buffer) => {
          bytesFromProvider += chunk.length;
        });

        if (mayBeRefusal(input.provider, status)) {
          // Read whole, nothing forwarded: it may be a refusal to wait out.
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          response.on('end', () => {
            settle({
              kind: 'read',
              answer: {
                status,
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
          return;
        }

        streaming = true;
        kept = undefined;
        // The provider's own status and headers, exactly as they came. A
        // gateway that rewrote either would be answering on behalf of a
        // service it only forwards to -- and an agent's own retry logic
        // reads these.
        input.outgoing.writeHead(status, response.headers);
        response.on('end', () => {
          settle({
            kind: 'done',
            value: { status, ...(stream && { stream }) },
          });
        });
        response.on('error', (error: unknown) => {
          input.outgoing.destroy();
          settle({
            kind: 'done',
            value: { status, failure: error, ...(stream && { stream }) },
          });
        });
        response.pipe(input.outgoing);
        // After the pipe, so each chunk is on its way to the container
        // before the copy of it is read.
        const contentType = response.headers['content-type'] ?? '';
        const isEventStream = contentType.startsWith('text/event-stream');
        const isJsonAnswer =
          input.incoming.method === 'POST' &&
          status >= 200 &&
          status < 300 &&
          contentType.startsWith('application/json');
        if (isEventStream || isJsonAnswer) {
          const headerWaitMs = headerRetryWaitMs(response.headers, at);
          const headerRetryAt =
            headerWaitMs === undefined
              ? undefined
              : at + Math.ceil(headerWaitMs);
          const reader = createStreamUsageReader(
            response.headers['content-encoding'],
            (refusal) => {
              void input.onRefusal(
                streamObservedRefusal({
                  refusal,
                  fallbackStatus: status,
                  at: input.now(),
                  headerRetryAt,
                  random: input.random,
                }),
              );
            },
            isEventStream ? 'events' : 'json',
          );
          stream = { reader, answeredAt: at };
          response.on('data', (chunk: Buffer) => {
            reader.write(chunk);
          });
        }
      });

      upstream.on('error', (error: unknown) => {
        if (!streaming) {
          settle({ kind: 'unanswered', error });
          return;
        }
        input.outgoing.destroy();
        settle({
          kind: 'done',
          value: {
            status: 'failed',
            failure: error,
            ...(stream && { stream }),
          },
        });
      });

      if (first) {
        input.incoming.pipe(upstream);
      } else {
        const body = Buffer.concat(kept ?? []);
        bytesToProvider += body.length;
        upstream.end(body);
      }
    });

  try {
    const held = await holdThroughRefusals<Streamed>({
      provider: input.provider,
      stop,
      holdMs: input.holdMs,
      now: input.now,
      random: input.random,
      onRefusal: input.onRefusal,
      attempt: (n) => attempt(n === 1),
      readyToAskAgain: () => bodyRead,
    });

    const base = {
      bytesToProvider,
      bytesFromProvider,
      attempts: held.attempts,
      waitedMs: held.waitedMs,
    };
    const ended = stop.reason();

    if (held.kind === 'answer') {
      // The provider's answer as it came, refusal or not, whenever the
      // client is still there to take it.
      if (held.ended !== 'client_gone' && ended !== 'client_gone') {
        answered = true;
        input.outgoing.writeHead(held.answer.status, held.answer.headers);
        input.outgoing.end(held.answer.body);
      }
      return {
        status: held.answer.status,
        ...base,
        durationMs: input.now() - startedAt,
        ...answerRecord(held, ended ?? held.ended),
      };
    }

    if (held.kind === 'unanswered') {
      // A status only if nothing has gone out yet, which on this path is
      // always: nothing of an unanswered try was forwarded.
      if (!input.outgoing.headersSent) {
        input.outgoing.writeHead(502, { 'content-type': 'application/json' });
        input.outgoing.end('{"error":"the provider could not be reached"}');
      }
      return {
        status: 'failed',
        ...base,
        durationMs: input.now() - startedAt,
        ...(ended === undefined
          ? { failure: held.error }
          : // What we did to the connection is not a fault of the provider's.
            { ended }),
      };
    }

    const { status, failure, stream } = held.value;
    const record: ProviderCallRecord = {
      status,
      ...base,
      durationMs: input.now() - startedAt,
      ...(ended === undefined ? {} : { ended }),
      // What we did to the connection is not a fault of the provider's.
      ...(failure === undefined || ended !== undefined ? {} : { failure }),
    };
    if (stream === undefined) return record;
    const reading = await stream.reader.finish(
      failure === undefined && ended === undefined,
    );
    return {
      ...record,
      ...(reading.usage === undefined
        ? {}
        : {
            usage: reading.usage,
            answeredAt: new Date(stream.answeredAt),
            completed: reading.completed,
          }),
      ...(reading.usageUnreadable === undefined
        ? {}
        : { usageUnreadable: reading.usageUnreadable }),
    };
  } finally {
    stop.dispose();
  }
}
