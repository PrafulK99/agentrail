'use server';

import { redirect } from 'next/navigation';
import type { SessionSnapshot } from '@agentrail/web-auth/types';
import { webAuth, withSession } from '@edition/auth-adapter';
import { routes } from '../routes';
import { authIsConfigured } from '@edition/auth-config.server';

export async function clearSession() {
  await webAuth().logout();
}

export async function endSession() {
  await clearSession();
  redirect(routes.login);
}

export async function reauthenticate() {
  if (!authIsConfigured()) return null;
  return (await withSession()).user ? routes.home : routes.login;
}

export async function readSessionIdentity() {
  const auth = authIsConfigured() ? await withSession() : { user: null };
  return auth.user
    ? {
        userId: auth.user.id,
        sessionId: auth.sessionId,
        organizationId: auth.organizationId,
      }
    : { userId: undefined, sessionId: undefined, organizationId: undefined };
}

export async function loadSession(refresh: boolean): Promise<SessionSnapshot> {
  if (!authIsConfigured()) return { identity: { user: null } };
  const session = refresh
    ? await webAuth().refreshSession()
    : await withSession();
  if (!session.user) return { identity: { user: null } };
  const { accessToken, ...identity } = session;
  return { identity, token: accessToken };
}
