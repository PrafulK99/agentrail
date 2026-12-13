import { SIMULATION_RUNNER_STAMP_HEADER } from '@agentrail/simulation-tokens';
import type { FastifyRequest } from 'fastify';

import { AuthenticationError } from '../errors/index.js';

/**
 * What stands in front of the routes a host of ours calls: a simulation
 * runner, or a readiness worker.
 *
 * They hand out work a customer asked for -- prompt text and run tokens that
 * can spend at a provider, or a workspace's URLs -- and they take back how it
 * ended. Before stamps they carried no credential at all, which was safe only
 * because nothing had been deployed: the build order was the protection, and
 * this replaces it with a check.
 *
 * **One `onRequest` hook on the whole plugin, not a change to any route.**
 * Every route registered under that plugin is covered the moment it exists,
 * so a new one cannot arrive unauthenticated by being forgotten.
 *
 * `onRequest` rather than `preHandler` because this reads nothing but a
 * header. On `preHandler` an unauthenticated caller's body is buffered,
 * parsed and validated first -- a report route allows 16 MB -- and a
 * malformed one is answered 400 before anyone asks who sent it, which tells a
 * caller that proved nothing both that the route exists and what shape it
 * wanted.
 *
 * **The caller is told nothing beyond "no".** Which part of the stamp failed
 * is a hint to whoever is making them; the log carries it, because an
 * operator needs the difference between a host with the wrong secret and a
 * host whose clock has drifted.
 */

/**
 * How far apart two machines' clocks may be. Sixty seconds is the same
 * convention the lease uses, and it is the whole of what makes a captured
 * stamp stop working.
 */
const CLOCK_TOLERANCE_SECONDS = 60;

type StampVerification<Valid extends { readonly kind: 'valid' }> =
  Valid | { readonly kind: 'invalid'; readonly reason: string };

export function requireStamp<
  Valid extends { readonly kind: 'valid' } = { readonly kind: 'valid' },
>(input: {
  readonly secret: string;
  /** The format these routes accept; each kind of host has its own. */
  readonly verify: (input: {
    readonly secret: string;
    readonly stamp: string;
    readonly now: Date;
    readonly toleranceSeconds: number;
  }) => StampVerification<Valid>;
  /** What the log says when a call is refused. */
  readonly refusal: string;
  /** Handed what a valid stamp says, for routes that record who called. */
  readonly accept?: (request: FastifyRequest, verification: Valid) => void;
}) {
  // `async` is load-bearing, not a style choice. Fastify hands a hook a third
  // `done` argument and, when the hook does not take one, waits on what it
  // returned instead -- so a synchronous hook that returns nothing leaves
  // every authorised request hanging until the handler deadline fires. It
  // fails only on the happy path, because a throw still propagates. Measured:
  // 62 seconds, then REQUEST_TIMEOUT.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  return async function verify(request: FastifyRequest): Promise<void> {
    const presented = request.headers[SIMULATION_RUNNER_STAMP_HEADER];
    const verification: StampVerification<Valid> =
      typeof presented === 'string'
        ? input.verify({
            secret: input.secret,
            stamp: presented,
            now: new Date(),
            toleranceSeconds: CLOCK_TOLERANCE_SECONDS,
          })
        : { kind: 'invalid', reason: 'absent' };

    if (verification.kind !== 'valid') {
      request.log.warn({ reason: verification.reason }, input.refusal);
      // The envelope carries only a code, this fixed message and the request
      // id -- there is nothing here a caller could learn from.
      throw new AuthenticationError(
        'This request is not signed correctly. Send it again with a valid signature.',
      );
    }
    input.accept?.(request, verification);
  };
}
