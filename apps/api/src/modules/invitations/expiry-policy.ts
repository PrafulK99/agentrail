export const INVITATION_VALIDITY_DAYS = 14;

/**
 * How far a provider invitation's `issuedAt` may sit from the local record's
 * creation time and still be accepted as the same invitation.
 *
 * Absorbs provider clock skew, request latency between the local insert and
 * the provider create, and the provider's timestamp granularity. Widening it
 * makes correlation looser, not safer: two invitations issued to the same
 * address inside the window become indistinguishable and the operation is
 * handed to an operator instead.
 */
export const INVITATION_EVIDENCE_MATCH_WINDOW_MS = 5 * 60 * 1_000;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1_000;
const INVITATION_VALIDITY_MILLISECONDS =
  INVITATION_VALIDITY_DAYS * MILLISECONDS_PER_DAY;
const MAX_EXTERNAL_EXPIRY_DRIFT_MILLISECONDS = 1_000;

export function invitationExpiryFor(issuedAt: Date): Date {
  return new Date(issuedAt.getTime() + INVITATION_VALIDITY_MILLISECONDS);
}

export function externalExpiryMatchesPolicy(
  issuedAt: Date,
  externalExpiresAt: Date,
): boolean {
  return (
    Math.abs(
      externalExpiresAt.getTime() - invitationExpiryFor(issuedAt).getTime(),
    ) <= MAX_EXTERNAL_EXPIRY_DRIFT_MILLISECONDS
  );
}
