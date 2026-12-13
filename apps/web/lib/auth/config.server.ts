import 'server-only';

import { z } from 'zod';

export function authIsConfigured() {
  return (
    z.string().min(32).safeParse(process.env.SESSION_SECRET).success &&
    z.url().safeParse(process.env.WEB_ORIGIN).success &&
    z.url().safeParse(process.env.API_INTERNAL_URL).success
  );
}
