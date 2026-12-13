import {
  SIMULATION_GATEWAY_STAMP_HEADER,
  verifySimulationGatewayStamp,
} from '@agentrail/simulation-tokens';
import type { FastifyRequest } from 'fastify';

import { AuthenticationError } from '../../errors/index.js';

/**
 * What stands in front of the routes the credential gateway calls: the usage
 * report, and the persona's reply.
 *
 * A run's spend is only worth recording if the agent cannot write it, and
 * the persona's model is only ours to spend through the gateway; every
 * container holds a run token. So the route asks for a gateway stamp,
 * made with the run-token SECRET, which the gateway holds and no container
 * does. One `onRequest` hook on the route's own plugin, as the runner's
 * routes have, and for the same reasons: it reads nothing but a header, and
 * a route added beside it later is covered by being there.
 *
 * The caller is told nothing beyond "no"; the log says why.
 */

/** The same convention the runner stamp uses. */
const CLOCK_TOLERANCE_SECONDS = 60;

export function requireGatewayStamp(secret: string) {
  // `async` is load-bearing: a hook that takes no `done` must return a
  // promise, or Fastify waits on one forever (see access/stamp-authentication.ts).
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  return async function verify(request: FastifyRequest): Promise<void> {
    const presented = request.headers[SIMULATION_GATEWAY_STAMP_HEADER];
    const verification =
      typeof presented === 'string'
        ? verifySimulationGatewayStamp({
            secret,
            stamp: presented,
            now: new Date(),
            toleranceSeconds: CLOCK_TOLERANCE_SECONDS,
          })
        : ({ kind: 'invalid', reason: 'absent' } as const);

    if (verification.kind === 'invalid') {
      request.log.warn(
        { reason: verification.reason },
        'refused a gateway call',
      );
      throw new AuthenticationError(
        'This request is not signed correctly. Send it again with a valid signature.',
      );
    }
  };
}
