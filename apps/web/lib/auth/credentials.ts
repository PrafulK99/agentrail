'use server';

import { canonicalEmailSchema } from '@agentrail/contracts';
import { LocalAuthError } from '@agentrail/web-auth/local-api';
import { redirect, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import {
  clearResetToken,
  readResetToken,
} from '../../features/auth/reset-intent.server';
import { routes } from '../routes';
import { localAuth } from './adapter';
import { authIsConfigured } from './config.server';
import type { AuthResult, WebAuthCredentials } from './credential-result';
import { signInDestination } from './sign-in.server';

const emailSchema = z.object({ email: canonicalEmailSchema });
const passwordSchema = z.string().min(8).max(256);
const signupSchema = emailSchema.extend({ password: passwordSchema });
const loginSchema = emailSchema.extend({
  password: z.string().min(1).max(256),
  returnTo: z.string(),
});

type LocalCredentialActions = WebAuthCredentials<
  z.input<typeof signupSchema>,
  string,
  string
>;

function credentialFailure(error: unknown): AuthResult {
  unstable_rethrow(error);
  if (!(error instanceof LocalAuthError)) throw error;
  if (error.status === 429)
    return { status: 'rejected', reason: 'rate-limited' };
  if (error.status === 401) return { status: 'rejected', reason: 'invalid' };
  if (error.status === 400) return { status: 'rejected', reason: 'expired' };
  throw error;
}

export const signInWithPassword: LocalCredentialActions['signInWithPassword'] =
  async (input) => {
    if (!authIsConfigured())
      return { status: 'rejected', reason: 'unconfigured' };
    const parsed = loginSchema.safeParse(input);
    if (!parsed.success) return { status: 'rejected', reason: 'invalid' };
    const { returnTo, ...credentials } = parsed.data;
    try {
      await localAuth().login(credentials);
    } catch (error) {
      if (error instanceof LocalAuthError && error.status === 403)
        return { status: 'rejected', reason: 'invalid' };
      return credentialFailure(error);
    }
    redirect(await signInDestination(returnTo));
  };

export const startSignUp: LocalCredentialActions['startSignUp'] = async (
  input,
) => {
  if (!authIsConfigured())
    return { status: 'rejected', reason: 'unconfigured' };
  const parsed = signupSchema.safeParse(input);
  if (!parsed.success) return { status: 'rejected', reason: 'invalid' };
  try {
    await localAuth().signup(parsed.data);
    return { status: 'verification-sent', email: parsed.data.email };
  } catch (error) {
    if (
      error instanceof LocalAuthError &&
      error.code === 'SIGNUP_INVITATION_REQUIRED'
    )
      return { status: 'rejected', reason: 'invitation-required' };
    return credentialFailure(error);
  }
};

export const resendVerification: LocalCredentialActions['resendVerification'] =
  async (email) => {
    if (!authIsConfigured())
      return { status: 'rejected', reason: 'unconfigured' };
    const parsed = canonicalEmailSchema.safeParse(email);
    if (!parsed.success) return { status: 'rejected', reason: 'invalid' };
    try {
      await localAuth().resendVerification(parsed.data);
      return { status: 'verification-sent', email: parsed.data };
    } catch (error) {
      return credentialFailure(error);
    }
  };

export const sendPasswordReset: LocalCredentialActions['sendPasswordReset'] =
  async (input) => {
    if (!authIsConfigured())
      return { status: 'rejected', reason: 'unconfigured' };
    const parsed = emailSchema.safeParse(input);
    if (!parsed.success) return { status: 'rejected', reason: 'invalid' };
    try {
      await localAuth().requestPasswordReset(parsed.data.email);
      return { status: 'reset-sent' };
    } catch (error) {
      return credentialFailure(error);
    }
  };

export const resetPassword: LocalCredentialActions['resetPassword'] = async (
  input,
) => {
  if (!authIsConfigured())
    return { status: 'rejected', reason: 'unconfigured' };
  const token = await readResetToken();
  if (!token) return { status: 'rejected', reason: 'expired' };
  const password = passwordSchema.safeParse(input.password);
  if (!password.success) return { status: 'rejected', reason: 'too-short' };
  try {
    await localAuth().confirmPasswordReset(token, password.data);
  } catch (error) {
    return credentialFailure(error);
  }
  await clearResetToken();
  redirect(routes.login);
};

export const verifyEmail: LocalCredentialActions['verifyEmail'] = async (
  token,
) => {
  if (!authIsConfigured())
    return { status: 'rejected', reason: 'unconfigured' };
  if (!z.string().min(1).max(256).safeParse(token).success)
    return { status: 'rejected', reason: 'invalid' };
  try {
    await localAuth().verifyEmail(token);
    return { status: 'verified' };
  } catch (error) {
    return credentialFailure(error);
  }
};
