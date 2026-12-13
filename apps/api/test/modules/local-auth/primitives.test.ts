import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { accountOf } from '../../../src/adapters/oauth-server/account.js';
import {
  invitationIdOfToken,
  invitationTokenOf,
  LOCAL_ID_PATTERN,
  localMembershipIdOf,
  localOrganizationIdOf,
  newLocalInvitationId,
  newLocalUserId,
} from '../../../src/modules/local-auth/ids.js';
import { deriveLocalAuthKeys } from '../../../src/modules/local-auth/keys.js';
import {
  hashPassword,
  MalformedPasswordHashError,
  verifyPassword,
} from '../../../src/modules/local-auth/password.js';

const SECRET = 'a-private-session-secret-of-at-least-32-chars';

describe('local sign-in primitives', () => {
  // Fails if someone stores a password in a form that verifies another one,
  // or drops Argon2id for something weaker.
  it('hashes passwords with Argon2id and verifies only the right one', async () => {
    const stored = await hashPassword('correct horse battery staple');
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/u);
    expect(stored).not.toContain('correct horse');
    await expect(
      verifyPassword('correct horse battery staple', stored),
    ).resolves.toBe(true);
    await expect(verifyPassword('correct horse battery', stored)).resolves.toBe(
      false,
    );
    await expect(verifyPassword('x', 'plain-text')).rejects.toBeInstanceOf(
      MalformedPasswordHashError,
    );
  });

  // Fails if someone derives two keys under one label: a session token's key
  // would then also sign invitation links.
  it('derives a distinct key for each use, and a working P-256 key for the MCP sign-in', () => {
    const keys = deriveLocalAuthKeys(SECRET);
    expect(keys.session.equals(keys.invitation)).toBe(false);
    expect(deriveLocalAuthKeys(SECRET).session.equals(keys.session)).toBe(true);
    expect(
      deriveLocalAuthKeys(`${SECRET}-other`).session.equals(keys.session),
    ).toBe(false);
    const jwk = keys.oauthSigningJwk;
    expect(jwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256' });
    const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
    const signature = sign('sha256', Buffer.from('payload'), privateKey);
    expect(
      verify(
        'sha256',
        Buffer.from('payload'),
        createPublicKey(privateKey),
        signature,
      ),
    ).toBe(true);
  });

  // Fails if someone accepts an invitation token that was not signed with
  // the invitation key, or names a different invitation than it was for.
  it('signs invitation tokens so only an untouched one names its invitation', () => {
    const { invitation, session } = deriveLocalAuthKeys(SECRET);
    const id = newLocalInvitationId();
    const token = invitationTokenOf(id, invitation);
    expect(invitationIdOfToken(token, invitation)).toBe(id);
    expect(invitationIdOfToken(token, session)).toBeUndefined();
    const other = newLocalInvitationId();
    expect(
      invitationIdOfToken(`${other}.${token.split('.')[1] ?? ''}`, invitation),
    ).toBeUndefined();
    expect(invitationIdOfToken(`${token}.extra`, invitation)).toBeUndefined();
  });

  it('issues colon-free local IDs, deriving the ones a retry must find again', () => {
    const user = newLocalUserId();
    const org = localOrganizationIdOf('01935e0b-1c2d-7e3f-8a9b-0c1d2e3f4a5b');
    expect(user).toMatch(LOCAL_ID_PATTERN);
    expect(org).toBe('lorg_01935e0b1c2d7e3f8a9b0c1d2e3f4a5b');
    expect(localMembershipIdOf(org, user)).toBe(localMembershipIdOf(org, user));
    expect(localMembershipIdOf(org, user)).toMatch(LOCAL_ID_PATTERN);
  });

  // Fails if someone narrows a connected app's account back to WorkOS IDs
  // alone (Core's sign-in would then refuse every grant it issued), or lets
  // an ID carry the colon the account splits on.
  it('reads a connected app account from WorkOS IDs and Core IDs alike', () => {
    expect(accountOf('user_01ABC:org_01DEF')).toEqual({
      externalAuthUserId: 'user_01ABC',
      externalAuthOrgId: 'org_01DEF',
    });
    const user = newLocalUserId();
    const org = localOrganizationIdOf('01935e0b-1c2d-7e3f-8a9b-0c1d2e3f4a5b');
    expect(accountOf(`${user}:${org}`)).toEqual({
      externalAuthUserId: user,
      externalAuthOrgId: org,
    });
    for (const malformed of ['user_1', 'a:b:c', ':org_1', 'user 1:org_1']) {
      expect(() => accountOf(malformed)).toThrow('directory user');
    }
  });
});
