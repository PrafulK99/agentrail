import { mintStamp, verifyStamp, type StampRejection } from './stamp-format.js';

/**
 * The admin stamp: how the control plane knows a caller is the admin panel.
 *
 * The `/admin/*` routes read every organization's people and usage and can
 * disable an account, so they are open to nothing that cannot prove it holds
 * the admin panel's secret. The panel calls them from its own server; the
 * browser never holds the secret or a stamp.
 *
 * **Its own prefix, so it opens nothing else.** The signature covers the
 * prefix, so an admin stamp is refused by the runner and readiness routes and
 * their stamps by these, even when the secrets are set to one value.
 *
 * The caller's name in the stamp is the operator the panel acts for. It is
 * recorded on every audit fact an action writes; it is data, not authority.
 *
 * **No published development value**, unlike the runner and readiness
 * secrets. Those let a developer's hosts reach each other with nothing
 * configured; the panel cannot start without a hand-set password anyway, and a
 * value anyone can read would open every account to whatever reaches a
 * developer's API. The secret is chosen where it is used, locally too.
 */
const PREFIX = 'argus-admin-';

export type AdminStampVerification =
  | { readonly kind: 'valid'; readonly operatorRef: string }
  | { readonly kind: 'invalid'; readonly reason: StampRejection };

export function mintAdminStamp(input: {
  readonly secret: string;
  readonly operatorRef: string;
  readonly issuedAt: Date;
}): string {
  return mintStamp(PREFIX, {
    secret: input.secret,
    callerId: input.operatorRef,
    issuedAt: input.issuedAt,
  });
}

export function verifyAdminStamp(input: {
  readonly secret: string;
  readonly stamp: string;
  readonly now: Date;
  readonly toleranceSeconds: number;
}): AdminStampVerification {
  const verification = verifyStamp(PREFIX, input);
  return verification.kind === 'valid'
    ? { kind: 'valid', operatorRef: verification.callerId }
    : verification;
}
