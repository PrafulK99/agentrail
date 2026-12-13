import 'server-only';
import { cookies } from 'next/headers';
import { sealData, unsealData } from 'iron-session';
import { z } from 'zod';

/**
 * The reset link's token, kept in a sealed HttpOnly cookie between the
 * link and the form, so it is never in the address bar, the history or a
 * request log while the person chooses a password, and never reaches
 * browser code. `/reset-password/open` writes it; `resetPassword` reads and
 * clears it. The cookie only reaches the reset page.
 */
export const resetCookieName = 'argus-password-reset';
export const resetCookiePath = '/reset-password';
export const resetTokenParameter = 'token';
export const resetLifetimeSeconds = 900;
export const resetTokenSchema = z.string().min(1).max(2048);

const resetIntentSchema = z.object({
  purpose: z.literal('password-reset'),
  token: resetTokenSchema,
});

function password() {
  return z.string().min(32).parse(process.env.SESSION_SECRET);
}

export function sealResetToken(token: string) {
  return sealData(
    resetIntentSchema.parse({ purpose: 'password-reset', token }),
    { password: password(), ttl: resetLifetimeSeconds },
  );
}

export async function readResetToken() {
  const cookie = (await cookies()).get(resetCookieName)?.value;
  if (!cookie) return null;
  const data = resetIntentSchema.safeParse(
    await unsealData<unknown>(cookie, {
      password: password(),
      ttl: resetLifetimeSeconds,
    }),
  );
  return data.success ? data.data.token : null;
}

export async function clearResetToken() {
  (await cookies()).delete({ name: resetCookieName, path: resetCookiePath });
}
