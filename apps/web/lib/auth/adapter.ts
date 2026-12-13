import 'server-only';

import { createNextLocalAuth } from '@agentrail/web-auth/next';
import { z } from 'zod';

// Next compiles its proxy and route handlers as separate bundles. They share
// one local rotation coordinator when they run in the same Node process.
const runtime = globalThis as typeof globalThis & {
  agentrailLocalWebAuth?: ReturnType<typeof createNextLocalAuth>;
};

export function localAuth() {
  return (runtime.agentrailLocalWebAuth ??= createNextLocalAuth(
    z.url().parse(process.env.API_INTERNAL_URL),
  ));
}

export const webAuth = localAuth;

export function withSession() {
  return localAuth().withSession();
}
