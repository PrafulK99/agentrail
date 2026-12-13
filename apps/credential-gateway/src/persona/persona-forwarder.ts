import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

import {
  mintSimulationGatewayStamp,
  SIMULATION_GATEWAY_EXECUTION_HEADER,
  SIMULATION_GATEWAY_STAMP_HEADER,
} from '@agentrail/simulation-tokens';

/**
 * The agent's question to its developer, passed to the control plane, which
 * answers as the run's default persona.
 *
 * This gateway never answers it and never asks a model: it forwards. It is
 * here at all because a container can reach nothing but this gateway, and the
 * gateway is what can say which execution is asking -- the one its verified
 * run token names. That goes in a header this gateway sets itself, never one
 * the container sent, and the body is streamed on unread and unchanged, as a
 * provider call's is: its size is the control plane's to bound, and holding
 * it here would let one container's upload take the memory every other run's
 * calls go through. The forward carries a gateway stamp, made as a usage
 * report's is, because a container holds a run token and must not be able to
 * speak to the control plane as the gateway.
 *
 * The control plane's own answer, status and body, goes back to the container
 * as it came. One that cannot be had -- no connection, or none before the run
 * token dies -- is a 502 with its reason in plain words: a fault of this
 * deployment, not of the agent.
 */

export type PersonaOutcome =
  /** The control plane answered, and its answer went to the container. */
  | { readonly kind: 'answered'; readonly status: number }
  /** The container went away first; the forward was ended with it. */
  | { readonly kind: 'abandoned' }
  | {
      readonly kind: 'unreachable';
      /** Plain words, for the container and the log alike. */
      readonly reason: string;
      readonly error: Error;
    };

export interface PersonaForwarder {
  forward(input: {
    /** From the verified run token, never from the container. */
    readonly executionId: string;
    /** The container's question, streamed on as it arrives. */
    readonly incoming: IncomingMessage;
    /**
     * Where the control plane's answer goes. Untouched when the outcome is
     * `unreachable` before any of it arrived, so the caller can say why.
     */
    readonly outgoing: ServerResponse;
    /** When the run token dies. The forward may not outlive it. */
    readonly expiresAt: Date;
  }): Promise<PersonaOutcome>;
}

/** The control plane did not answer before the run token died. */
export class PersonaNoAnswerError extends Error {
  override readonly name = 'PersonaNoAnswerError';
}

export function createPersonaForwarder(options: {
  /** Where the control plane is: its address, without a path. */
  readonly controlUrl: string;
  /** The run-token secret. It never crosses the wire. */
  readonly secret: string;
  readonly now: () => Date;
}): PersonaForwarder {
  const url = new URL('/internal/simulations/persona', options.controlUrl);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return {
    forward(input) {
      return new Promise<PersonaOutcome>((resolve) => {
        let settled = false;
        const settle = (outcome: PersonaOutcome): void => {
          if (settled) return;
          settled = true;
          clearTimeout(livingOnBorrowedTime);
          resolve(outcome);
        };
        const unreachable = (error: Error, answering: boolean): void => {
          settle({
            kind: 'unreachable',
            reason:
              error instanceof PersonaNoAnswerError
                ? error.message
                : answering
                  ? "the control plane's answer broke off"
                  : 'the control plane could not be reached',
            error,
          });
        };

        const contentType = input.incoming.headers['content-type'];
        // Built from nothing rather than from the container's headers, so a
        // container's own execution header can never reach the control plane.
        const upstream = request(url, {
          method: 'POST',
          headers: {
            ...(contentType === undefined
              ? {}
              : { 'content-type': contentType }),
            [SIMULATION_GATEWAY_STAMP_HEADER]: mintSimulationGatewayStamp({
              secret: options.secret,
              issuedAt: options.now(),
            }),
            [SIMULATION_GATEWAY_EXECUTION_HEADER]: input.executionId,
          },
        });

        // No number of its own: a socket may not outlive its token.
        const livingOnBorrowedTime = setTimeout(
          () => {
            upstream.destroy(
              new PersonaNoAnswerError(
                'the control plane did not answer before the run token expired',
              ),
            );
          },
          Math.max(0, input.expiresAt.getTime() - options.now().getTime()),
        ).unref();

        upstream.on('response', (response: IncomingMessage) => {
          const status = response.statusCode ?? 502;
          const answerType = response.headers['content-type'];
          input.outgoing.writeHead(
            status,
            answerType === undefined ? {} : { 'content-type': answerType },
          );
          response.on('end', () => {
            settle({ kind: 'answered', status });
          });
          response.on('error', (error: Error) => {
            input.outgoing.destroy();
            unreachable(error, true);
          });
          response.pipe(input.outgoing);
        });

        upstream.on('error', (error: Error) => {
          // Once the control plane's status is on the wire, a 502 would tell
          // the container something untrue; the connection is cut instead.
          if (input.outgoing.headersSent) input.outgoing.destroy();
          unreachable(error, input.outgoing.headersSent);
        });

        // The container went away, or the agent gave up on its question:
        // nobody is left to read an answer, and an upload left half-sent
        // would hold the control plane's connection until the token died.
        input.outgoing.on('close', () => {
          if (settled) return;
          upstream.destroy();
          settle({ kind: 'abandoned' });
        });

        input.incoming.pipe(upstream);
      });
    },
  };
}
