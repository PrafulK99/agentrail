import { sealData, unsealData } from 'iron-session';
import { z } from 'zod';
import { localSessionSchema } from './local-api';

const webSessionSchema = localSessionSchema.extend({ email: z.email() });
const secretSchema = z.string().min(32);
export type LocalWebSession = z.infer<typeof webSessionSchema>;

export function sessionSecret() {
  return secretSchema.parse(process.env.SESSION_SECRET);
}

export async function sealSession(session: LocalWebSession) {
  return sealData(session, {
    password: sessionSecret(),
    ttl: Math.max(
      1,
      Math.ceil((Date.parse(session.sessionExpiresAt) - Date.now()) / 1000),
    ),
  });
}

export async function unsealSession(sealed: string) {
  const session = webSessionSchema.safeParse(
    await unsealData<unknown>(sealed, { password: sessionSecret() }),
  );
  return session.success &&
    Date.parse(session.data.sessionExpiresAt) > Date.now()
    ? session.data
    : null;
}

export class InvalidSealedSessionError extends Error {}
