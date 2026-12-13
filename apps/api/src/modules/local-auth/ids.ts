import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * The IDs Core's own directory issues, stored in the same `external_auth_id`
 * columns a WorkOS ID fills in the hosted product. Each is a prefix and 32
 * hex digits: never a colon, so a connected app's account (`<user>:<org>`)
 * still splits in one place, and never WorkOS's `user_`/`org_` prefixes, so
 * the two can never collide in one database.
 *
 * An organization's and a membership's IDs are derived from what they belong
 * to, so asking the directory again after a failure finds the same one.
 */
export const LOCAL_ID_PATTERN = /^l(?:user|org|mem|inv)_[0-9a-f]{32}$/u;

const hex32 = (bytes: Buffer) => bytes.toString('hex').slice(0, 32);

export function newLocalUserId(): string {
  return `luser_${hex32(randomBytes(16))}`;
}

/** An organization's directory ID, from its own (`organizations.id`). */
export function localOrganizationIdOf(orgId: string): string {
  return `lorg_${orgId.replaceAll('-', '').toLowerCase()}`;
}

export function localMembershipIdOf(
  externalOrgId: string,
  externalUserId: string,
): string {
  return `lmem_${hex32(
    createHash('sha256').update(`${externalOrgId}:${externalUserId}`).digest(),
  )}`;
}

export function newLocalInvitationId(): string {
  return `linv_${hex32(randomBytes(16))}`;
}

/**
 * The token in an invitation's acceptance link: the invitation's ID and an
 * HMAC of it under the `invitation` key. Nothing is stored for it; it can be
 * checked, and the invitation's own status and expiry decide what it is
 * worth.
 */
export function invitationTokenOf(invitationId: string, key: Buffer): string {
  const signature = createHmac('sha256', key)
    .update(invitationId)
    .digest('base64url');
  return `${invitationId}.${signature}`;
}

/** The invitation a token names, or `undefined` when it is not one we signed. */
export function invitationIdOfToken(
  token: string,
  key: Buffer,
): string | undefined {
  const [invitationId, signature, extra] = token.split('.');
  if (
    invitationId === undefined ||
    signature === undefined ||
    extra !== undefined ||
    !invitationId.startsWith('linv_') ||
    !LOCAL_ID_PATTERN.test(invitationId)
  ) {
    return undefined;
  }
  const expected = Buffer.from(
    invitationTokenOf(invitationId, key).split('.')[1] ?? '',
    'utf8',
  );
  const given = Buffer.from(signature, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return undefined;
  }
  return invitationId;
}
