'use server';
import { redirect } from 'next/navigation';
import { endSession } from '../../lib/auth/actions';
import { routes } from '../../lib/routes';
import { connectRequestIdSchema, rememberConnectReturn } from './return.server';

/**
 * Each way off the approval page keeps the approval to come back to
 * (`/connect/resume`). The page binds the pending sign-in's id; anything else
 * a caller sends is refused before it is sealed.
 */
async function remember(request: unknown) {
  const parsed = connectRequestIdSchema.safeParse(request);
  if (!parsed.success) redirect(routes.home);
  await rememberConnectReturn(parsed.data);
}

export async function connectSignIn(request: unknown) {
  await remember(request);
  redirect(routes.login);
}

export async function connectSignUp(request: unknown) {
  await remember(request);
  redirect(routes.signup);
}

/** No organization yet: the usual setup, invite-code gate included, then back. */
export async function connectSetUp(request: unknown) {
  await remember(request);
  redirect(routes.home);
}

export async function connectChangeAccount(request: unknown) {
  await remember(request);
  await endSession();
}
