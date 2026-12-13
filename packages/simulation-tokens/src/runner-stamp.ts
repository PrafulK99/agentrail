import { mintStamp, verifyStamp, type StampRejection } from './stamp-format.js';

/**
 * The runner stamp: how the control plane knows a caller is one of our runner
 * hosts.
 *
 * The three `/internal/simulations/*` routes hand out prompts and run tokens
 * and take endings back. Anything that can reach them can read a customer's
 * prompt, spend on their behalf, and overwrite how a run finished. They have
 * carried no credential at all until now, which was safe only because nothing
 * was ever deployed: the build order was the protection, and this replaces it.
 *
 * **The shared secret never crosses the wire.** What crosses is a proof that
 * the caller holds it: an HMAC over the runner's own name and the moment, so
 * a stamp that is captured is worth nothing a minute later. Sending the secret
 * itself would put it in a header, in a proxy's log, and in every place a
 * header is ever written down.
 *
 * **What it proves and what it does not.** It proves the caller holds the
 * secret and that the stamp was made recently. It does not bind the stamp to a
 * particular body -- Fastify parses a request before a handler sees it, and
 * re-serializing the parsed value to hash it is not the bytes that arrived. An
 * attacker positioned to capture a stamp is positioned to capture the request
 * and its answer too, so binding it would move nothing; the window is what
 * makes a captured stamp stop working.
 */

/**
 * Not `sk-`: this is nobody's API key and should not look like one in a log.
 */
const PREFIX = 'argus-runner-';

/**
 * Where a stamp travels. It lives beside the format for the same reason the
 * format lives here at all: the control plane refuses every call without it
 * and the runner is the only caller, so a name spelled independently on each
 * side is a drift that would idle every runner host at once with nothing
 * failing anywhere.
 */
export const SIMULATION_RUNNER_STAMP_HEADER = 'x-argus-runner-stamp';

/**
 * The secret a developer machine's control plane and runner share, published
 * here once so the two agree with nothing configured. Published means anyone
 * who can read this repository can make a stamp with it, so the control plane
 * refuses to boot with it in `dev` and `prod`.
 */
export const SIMULATION_RUNNER_LOCAL_SECRET =
  'argus-local-development-runner-secret-0000';

/**
 * The setup pool's own secret on a developer machine:
 * a setup-pool runner signs its
 * stamps with `SDK_SETUP_RUNNER_SECRET`, never the simulation runners', so a
 * process that escapes a setup container cannot claim simulation work, nor
 * a simulation host setup work. Published, so a deployed control plane
 * refuses it, as it refuses the simulation one.
 */
export const SDK_SETUP_RUNNER_LOCAL_SECRET =
  'argus-local-development-sdk-setup-runner-secret';

export type SimulationRunnerStampRejection = StampRejection;

export type SimulationRunnerStampVerification =
  | { readonly kind: 'valid'; readonly runnerId: string }
  | {
      readonly kind: 'invalid';
      readonly reason: SimulationRunnerStampRejection;
    };

export function mintSimulationRunnerStamp(input: {
  readonly secret: string;
  readonly runnerId: string;
  readonly issuedAt: Date;
}): string {
  return mintStamp(PREFIX, {
    secret: input.secret,
    callerId: input.runnerId,
    issuedAt: input.issuedAt,
  });
}

export function verifySimulationRunnerStamp(input: {
  readonly secret: string;
  readonly stamp: string;
  readonly now: Date;
  readonly toleranceSeconds: number;
}): SimulationRunnerStampVerification {
  const verification = verifyStamp(PREFIX, input);
  return verification.kind === 'valid'
    ? { kind: 'valid', runnerId: verification.callerId }
    : verification;
}
