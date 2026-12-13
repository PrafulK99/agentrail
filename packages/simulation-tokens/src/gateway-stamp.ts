import { mintStamp, verifyStamp, type StampRejection } from './stamp-format.js';

/**
 * The gateway stamp: how the control plane knows a usage report comes from
 * the credential gateway.
 *
 * The gateway counts what every provider call spent and reports it, and the
 * count is only worth having if nothing else can report one: a container that
 * could would be the agent writing its own bill. The container holds a run
 * token, so the run token cannot be the credential. The run token's SECRET
 * can: the gateway and the control plane already share it, and no container
 * ever holds it. It is a stamp (`stamp-format.ts`) under its own prefix, which is
 * what keeps a run token -- signed with that same secret -- from being
 * relabelled as one.
 */

const PREFIX = 'argus-gateway-';

/** Where it travels, spelled once for both sides. */
export const SIMULATION_MODEL_CALL_HEADER = 'x-argus-model-call-id';

export const SIMULATION_GATEWAY_STAMP_HEADER = 'x-argus-gateway-stamp';

/**
 * Which execution a forwarded call is for: set only by the gateway, from the
 * run token it verified, and believed only under its stamp. The gateway
 * overwrites any a container sends, so a container cannot name another run.
 */
export const SIMULATION_GATEWAY_EXECUTION_HEADER = 'x-argus-execution-id';

/** There is one gateway, so the name it puts in a stamp says nothing more. */
const MAKER = 'credential-gateway';

export type SimulationGatewayStampVerification =
  | { readonly kind: 'valid' }
  | { readonly kind: 'invalid'; readonly reason: StampRejection };

export function mintSimulationGatewayStamp(input: {
  /** The run-token secret. */
  readonly secret: string;
  readonly issuedAt: Date;
}): string {
  return mintStamp(PREFIX, { ...input, callerId: MAKER });
}

export function verifySimulationGatewayStamp(input: {
  readonly secret: string;
  readonly stamp: string;
  readonly now: Date;
  readonly toleranceSeconds: number;
}): SimulationGatewayStampVerification {
  const verified = verifyStamp(PREFIX, input);
  return verified.kind === 'valid' ? { kind: 'valid' } : verified;
}
