import { publicErrorResponseSchema } from '@agentrail/contracts';
import { parseSetCookie, stringifyCookie } from 'cookie';
import { z } from 'zod';
import type { RotationCredentials } from './rotation';

class LocalAuthProtocolError extends Error {}

const refreshCookieNameSchema = z.enum([
  '__Host-agentrail_session',
  'agentrail_session',
]);

export interface LocalCredentials extends RotationCredentials {
  cookieName: z.infer<typeof refreshCookieNameSchema>;
}

const sessionSchema = z.object({
  accessToken: z.string(),
  accessTokenExpiresAt: z.iso.datetime(),
  csrfToken: z.string(),
  sessionExpiresAt: z.iso.datetime(),
  organizationId: z.string().nullable(),
});

export const localSessionSchema = sessionSchema.extend({
  cookieName: refreshCookieNameSchema,
  refreshToken: z.string().min(1),
});

export type LocalSession = z.infer<typeof localSessionSchema>;

export class LocalAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super(`Local auth returned HTTP ${status}`);
  }
}

type PasswordCredentials = { email: string; password: string };

export type ClientAddress = () => Promise<string | null>;
export function createLocalAuthApi(
  origin: string,
  clientAddress?: ClientAddress,
) {
  const base = new URL(origin);

  async function post(path: string, body?: object, session?: LocalCredentials) {
    // A rotation coordinator is shared by browsers. Never cache an address on it.
    const address = await clientAddress?.();
    const response = await fetch(new URL(`/v1/auth/local/${path}`, base), {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        ...(address ? { 'x-forwarded-for': address } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(session
          ? {
              cookie: stringifyCookie({
                [session.cookieName]: session.refreshToken,
              }),
              'x-csrf-token': session.csrfToken,
            }
          : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (
      path === 'signup' &&
      response.status === 403 &&
      response.headers.get('content-type')?.includes('application/json')
    ) {
      const refusal = publicErrorResponseSchema.safeParse(
        await response.json(),
      );
      throw new LocalAuthError(response.status, refusal.data?.code);
    }
    if (!response.ok) throw new LocalAuthError(response.status);
    return response;
  }

  async function accept(
    path: string,
    body?: object,
    session?: LocalCredentials,
  ) {
    const response = await post(path, body, session);
    z.object({ status: z.literal('accepted') }).parse(await response.json());
  }

  async function sessionFrom(response: Response): Promise<LocalSession> {
    const refreshCookie = response.headers
      .getSetCookie()
      .map((header) => parseSetCookie(header))
      .find((cookie) => refreshCookieNameSchema.safeParse(cookie.name).success);
    if (!refreshCookie?.value)
      throw new LocalAuthProtocolError(
        'Local auth did not issue a refresh cookie',
      );
    return {
      ...sessionSchema.parse(await response.json()),
      refreshToken: refreshCookie.value,
      cookieName: refreshCookieNameSchema.parse(refreshCookie.name),
    };
  }

  return {
    signup: (input: PasswordCredentials) => accept('signup', input),
    login: async (input: PasswordCredentials) =>
      sessionFrom(await post('login', input)),
    refresh: async (session: LocalCredentials, organizationId?: string) =>
      sessionFrom(
        await post(
          'refresh',
          organizationId ? { organizationId } : undefined,
          session,
        ),
      ),
    logout: (session: LocalCredentials) => accept('logout', undefined, session),
    verifyEmail: (token: string) => accept('verify-email', { token }),
    resendVerification: (email: string) =>
      accept('verify-email/resend', { email }),
    requestPasswordReset: (email: string) =>
      accept('password-reset', { email }),
    confirmPasswordReset: (token: string, password: string) =>
      accept('password-reset/confirm', { token, password }),
  };
}
