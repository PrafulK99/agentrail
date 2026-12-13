import { randomUUID } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';
import {
  errors as joseErrors,
  jwtVerify,
  SignJWT,
  type JWTPayload,
} from 'jose';

import { isCanonicalUuid } from '../../domain/uuid.js';
import { AuthenticationError } from '../../errors/index.js';
import type {
  DirectUserPrincipal,
  ExternalAuthAccessTokenVerifier,
} from '../../ports/external-auth-access-token.js';
import { findLiveSession } from './repository.js';

/**
 * Browser sessions' access tokens: short-lived HS256 JWTs under the
 * `session` key. Their issuer and audience are their own, so no token minted
 * for anything else verifies here: the MCP sign-in server's tokens are
 * opaque, found by their hash, issued by the MCP server's origin, and
 * checked only by `requireConnectedApp`.
 */
export const SESSION_TOKEN_ISSUER = 'urn:agentrail:local-auth:session';
export const SESSION_TOKEN_AUDIENCE = 'urn:agentrail:api';
export const ACCESS_TOKEN_SECONDS = 15 * 60;

const ALGORITHM = 'HS256';
const SESSION_REFUSED = 'Your session is no longer valid. Sign in again.';

export interface SessionTokenClaims {
  /** The person's directory ID (`users.external_auth_id`). */
  readonly externalUserId: string;
  readonly sessionId: string;
  /** The organization's directory ID the session acts in, if it has one. */
  readonly externalOrgId: string | null;
}

export async function mintSessionAccessToken(
  claims: SessionTokenClaims,
  key: Buffer,
  issuedAt: Date,
): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(issuedAt.getTime() / 1000);
  const exp = iat + ACCESS_TOKEN_SECONDS;
  const token = await new SignJWT({
    sid: claims.sessionId,
    ...(claims.externalOrgId ? { org_id: claims.externalOrgId } : {}),
  })
    .setProtectedHeader({ alg: ALGORITHM, typ: 'at+jwt' })
    .setIssuer(SESSION_TOKEN_ISSUER)
    .setAudience(SESSION_TOKEN_AUDIENCE)
    .setSubject(claims.externalUserId)
    .setJti(randomUUID())
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(key);
  return { token, expiresAt: new Date(exp * 1000) };
}

/**
 * Verifies a session access token, then that its session is still live in
 * PostgreSQL: a sign-out or a password reset ends a session at once, not
 * when its last token expires.
 */
export function createSessionTokenVerifier({
  database,
  key,
  now = () => new Date(),
}: {
  database: DatabaseRuntime['db'];
  key: Buffer;
  now?: () => Date;
}): ExternalAuthAccessTokenVerifier {
  return {
    async verifyAccessToken(token) {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, key, {
          algorithms: [ALGORITHM],
          issuer: SESSION_TOKEN_ISSUER,
          audience: SESSION_TOKEN_AUDIENCE,
          typ: 'at+jwt',
          currentDate: now(),
          requiredClaims: ['sub', 'sid', 'jti', 'iat', 'exp'],
        }));
      } catch (error) {
        if (error instanceof joseErrors.JOSEError) {
          throw new AuthenticationError(SESSION_REFUSED, { cause: error });
        }
        throw error;
      }
      const { sub, sid, jti, iat, exp, org_id: orgId } = payload;
      if (
        typeof sub !== 'string' ||
        typeof sid !== 'string' ||
        typeof jti !== 'string' ||
        typeof iat !== 'number' ||
        typeof exp !== 'number' ||
        (orgId !== undefined && typeof orgId !== 'string')
      ) {
        throw new AuthenticationError(SESSION_REFUSED);
      }
      // A session ID that is not a UUID names no session.
      const live = isCanonicalUuid(sid)
        ? await findLiveSession(database, {
            sessionId: sid,
            externalUserId: sub,
            now: now(),
          })
        : undefined;
      if (!live) throw new AuthenticationError(SESSION_REFUSED);
      const principal: DirectUserPrincipal = {
        mode: 'direct_user',
        caller: { type: 'user', externalAuthUserId: sub },
        authority: { externalAuthUserId: sub },
        externalAuthSessionId: sid,
        tokenId: jti,
        issuedAt: new Date(iat * 1000),
        expiresAt: new Date(exp * 1000),
        ...(orgId !== undefined ? { externalAuthOrgId: orgId } : {}),
      };
      return principal;
    },
  };
}
