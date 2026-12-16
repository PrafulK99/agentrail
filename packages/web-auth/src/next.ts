import 'server-only';

import { decodeJwt } from 'jose';
import { cookies, headers } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { secureWebCookie } from './cookie-policy';
import { LocalAuthError } from './local-api';
import { createLocalSessionAdapter } from './local-session';
import {
  InvalidSealedSessionError,
  unsealSession,
  type LocalWebSession,
} from './seal';
import type { WebAuthServer, WebSession } from './types';

const cookieName = 'agentrail_web_session';
const claimsSchema = z.object({ sub: z.string(), sid: z.string() });

function cookieOptions(sessionExpiresAt: string, secure: boolean) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
    expires: new Date(sessionExpiresAt),
  };
}

function webSession(session: LocalWebSession): WebSession {
  const claims = claimsSchema.parse(decodeJwt(session.accessToken));
  return {
    user: {
      id: claims.sub,
      email: session.email,
      firstName: null,
      lastName: null,
      profilePictureUrl: null,
    },
    sessionId: claims.sid,
    ...(session.organizationId
      ? { organizationId: session.organizationId }
      : {}),
    accessToken: session.accessToken,
  };
}

export function createNextLocalAuth(origin: string) {
  const adapter = createLocalSessionAdapter(origin, async () => {
    if (process.env.TRUST_PROXY_HEADERS !== 'true') return null;
    // Only the nearest proxy is trusted, matching the API's single-hop policy.
    return (
      (await headers()).get('x-forwarded-for')?.split(',').at(-1)?.trim() ??
      null
    );
  });
  const secure = secureWebCookie();

  async function rotate(sealed: string, organizationId?: string) {
    try {
      return await adapter.refresh(sealed, organizationId);
    } catch (error) {
      if (error instanceof LocalAuthError && error.status === 401) return null;
      throw error;
    }
  }

  const nextAuth = {
    ...adapter,
    async login(input: { email: string; password: string }) {
      const sealed = await adapter.login(input);
      const session = await unsealSession(sealed);
      if (!session)
        throw new InvalidSealedSessionError('New local session is invalid');
      (await cookies()).set(
        cookieName,
        sealed,
        cookieOptions(session.sessionExpiresAt, secure),
      );
    },
    async withSession(): Promise<WebSession> {
      const sealed = (await cookies()).get(cookieName)?.value;
      const session = sealed ? await unsealSession(sealed) : null;
      return session ? webSession(session) : { user: null };
    },
    async refreshSession(organizationId?: string): Promise<WebSession> {
      const jar = await cookies();
      const sealed = jar.get(cookieName)?.value;
      const rotated = sealed ? await rotate(sealed, organizationId) : null;
      const session = rotated
        ? await unsealSession(rotated.sealedSession)
        : null;
      if (!session || !rotated) {
        jar.delete(cookieName);
        return { user: null };
      }
      jar.set(
        cookieName,
        rotated.sealedSession,
        cookieOptions(session.sessionExpiresAt, secure),
      );
      return webSession(session);
    },
    async confirmPasswordReset(token: string, password: string) {
      await adapter.confirmPasswordReset(token, password);
      (await cookies()).delete(cookieName);
    },
    async logout() {
      const jar = await cookies();
      const sealed = jar.get(cookieName)?.value;
      if (sealed) {
        try {
          await adapter.logout(sealed);
        } catch (error) {
          if (!(error instanceof LocalAuthError) || error.status !== 401)
            throw error;
        }
      }
      jar.delete(cookieName);
    },
    async authProxy(request: NextRequest) {
      const sealed = request.cookies.get(cookieName)?.value;
      if (!sealed) return NextResponse.next();
      const session = await unsealSession(sealed);
      if (session && Date.parse(session.accessTokenExpiresAt) > Date.now())
        return NextResponse.next();

      const rotated = session ? await rotate(sealed) : null;
      const next = rotated ? await unsealSession(rotated.sealedSession) : null;
      if (rotated && next)
        request.cookies.set(cookieName, rotated.sealedSession);
      else request.cookies.delete(cookieName);
      const response = NextResponse.next({
        request: { headers: request.headers },
      });
      if (rotated && next)
        response.cookies.set(
          cookieName,
          rotated.sealedSession,
          cookieOptions(next.sessionExpiresAt, secure),
        );
      else response.cookies.delete(cookieName);
      return response;
    },
  };
  return nextAuth satisfies WebAuthServer;
}
