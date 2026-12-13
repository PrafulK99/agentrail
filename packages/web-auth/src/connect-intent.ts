import 'server-only';
import { cookies } from 'next/headers';
import { sealData, unsealData } from 'iron-session';
import { connectRequestParamsSchema } from '@agentrail/contracts';
import { z } from 'zod';
import { secureWebCookie } from './cookie-policy';

/**
 * The approval a signed-out person set out from, kept in a sealed HttpOnly
 * cookie while they sign in, sign up or set up an organization,
 * the way an
 * invitation link survives sign-up. The /connect page's buttons write it;
 * `/connect/resume` reads it, clears it and opens the approval again. It names
 * only the pending sign-in, which grants nothing: the approval still needs
 * the person signed in and the MCP host's own cookies.
 */
export const connectCookieName = 'argus-connect';
/** As long as the sign-in server keeps a pending sign-in. */
export const connectLifetimeSeconds = 3600;

export const connectRequestIdSchema = connectRequestParamsSchema.shape.uid;

// `purpose` keeps another sealed value of this app from reading as one.
const connectReturnSchema = z
  .object({
    purpose: z.literal('connect'),
    request: connectRequestIdSchema,
    expiresAt: z.number(),
  })
  .strict();

function password() {
  return z.string().min(32).parse(process.env.SESSION_SECRET);
}

/** The cookie's value for a pending sign-in id; refuses anything else. */
export function sealConnectReturn(request: string) {
  return sealData(
    connectReturnSchema.parse({
      purpose: 'connect',
      request,
      expiresAt: Date.now() + connectLifetimeSeconds * 1000,
    }),
    { password: password(), ttl: connectLifetimeSeconds },
  );
}

/** The pending sign-in a sealed value names, or null when it names none. */
export async function connectRequestOf(sealed: string | undefined) {
  if (!sealed) return null;
  const data = connectReturnSchema.safeParse(
    await unsealData<unknown>(sealed, {
      password: password(),
      ttl: connectLifetimeSeconds,
    }),
  );
  return data.success && data.data.expiresAt > Date.now()
    ? data.data.request
    : null;
}

/** The pending sign-in this browser set out from, or null. */
export async function readConnectReturn() {
  return connectRequestOf((await cookies()).get(connectCookieName)?.value);
}

/** Sets the cookie on the response a server action or route is making. */
export async function rememberConnectReturn(request: string) {
  (await cookies()).set(connectCookieName, await sealConnectReturn(request), {
    httpOnly: true,
    secure: secureWebCookie(),
    sameSite: 'lax',
    path: '/',
    maxAge: connectLifetimeSeconds,
  });
}

/** Whether an app's approval waits for this browser to come back to it. */
export async function connectReturnPending() {
  return (await readConnectReturn()) !== null;
}
