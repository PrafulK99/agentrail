import 'server-only';
import { cookies } from 'next/headers';
import { sealData, unsealData } from 'iron-session';
import { z } from 'zod';

export const invitationCookieName = 'argus-invitation';
export const invitationTokenParameter = 'invitation_token';
export const invitationLifetimeSeconds = 900;
export const invitationIntentSchema = z.object({
  purpose: z.literal('invitation'),
  token: z.string().min(1).max(2048),
  expiresAt: z.number(),
});
function password() {
  return z.string().min(32).parse(process.env.SESSION_SECRET);
}
export async function sealInvitation(token: string) {
  return sealData(
    invitationIntentSchema.parse({
      purpose: 'invitation',
      token,
      expiresAt: Date.now() + invitationLifetimeSeconds * 1000,
    }),
    { password: password(), ttl: invitationLifetimeSeconds },
  );
}
export async function readInvitation() {
  const cookie = (await cookies()).get(invitationCookieName)?.value;
  if (!cookie) return null;
  const data = invitationIntentSchema.safeParse(
    await unsealData<unknown>(cookie, {
      password: password(),
      ttl: invitationLifetimeSeconds,
    }),
  );
  return data.success && data.data.expiresAt > Date.now()
    ? data.data.token
    : null;
}
