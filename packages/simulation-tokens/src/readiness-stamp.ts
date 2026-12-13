import { mintStamp, verifyStamp, type StampRejection } from './stamp-format.js';

/**
 * The readiness stamp: how the control plane knows a caller is one of its
 * readiness workers.
 *
 * The two `/internal/agent-readiness/*` routes hand out a workspace's URLs and
 * where to store its evidence, and take a scan's ending back. A stamp proves
 * the caller holds the readiness worker's secret and made it recently, as the
 * runner stamp does for simulations.
 *
 * **Its own prefix, so it opens nothing else.** The signature covers the
 * prefix, so a readiness stamp is refused by the simulation routes and a
 * runner stamp by these, even when both secrets are set to one value. A
 * readiness machine reads the open web; it must never be able to claim a
 * simulation run, which hands out prompt text and provider-spending tokens.
 *
 * It travels in the same header as the runner stamp: the prefix, not the
 * header, says which kind it is.
 */
const PREFIX = 'argus-readiness-';

/**
 * The secret a developer machine's control plane and readiness worker share,
 * published here once so the two agree with nothing configured. Published
 * means anyone who can read this repository can make a stamp with it, so a
 * deployed control plane refuses it.
 */
export const READINESS_WORKER_LOCAL_SECRET =
  'argus-local-development-readiness-secret-00';

export type ReadinessWorkerStampVerification =
  | { readonly kind: 'valid'; readonly workerId: string }
  | { readonly kind: 'invalid'; readonly reason: StampRejection };

export function mintReadinessWorkerStamp(input: {
  readonly secret: string;
  readonly workerId: string;
  readonly issuedAt: Date;
}): string {
  return mintStamp(PREFIX, {
    secret: input.secret,
    callerId: input.workerId,
    issuedAt: input.issuedAt,
  });
}

export function verifyReadinessWorkerStamp(input: {
  readonly secret: string;
  readonly stamp: string;
  readonly now: Date;
  readonly toleranceSeconds: number;
}): ReadinessWorkerStampVerification {
  const verification = verifyStamp(PREFIX, input);
  return verification.kind === 'valid'
    ? { kind: 'valid', workerId: verification.callerId }
    : verification;
}
