'use client';

import { useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { canonicalEmailSchema } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { z } from 'zod';
import {
  resendVerification,
  sendPasswordReset,
  signInWithPassword,
  startSignUp,
} from '../../lib/auth/credentials';
import type { AuthResult } from '../../lib/auth/credential-result';
import { routes } from '../../lib/routes';
import {
  AuthAlert,
  AuthHeading,
  AuthInput,
  AuthLabel,
  AuthSubmit,
  AuthSwitch,
  errorIdOf,
} from './auth-fields';
import { authCopy } from './copy';
import { rejectionMessage } from './rejection';

const loginSchema = z.object({
  email: canonicalEmailSchema,
  password: z.string().min(1).max(256),
});
const signupSchema = loginSchema.extend({
  password: z.string().min(8).max(256),
});
type Values = z.output<typeof loginSchema>;

const invalidPasswordCopy = {
  signup: authCopy.reset.short,
  login: authCopy.login.invalid,
};

export function PasswordEntry({
  configured,
  returnTo,
  variant,
}: {
  configured: boolean;
  returnTo: string;
  variant: 'signup' | 'login';
}) {
  const signup = variant === 'signup';
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [verificationEmail, setVerificationEmail] = useState<string>();
  const copy = signup ? authCopy.signup : authCopy.login;
  const form = useForm<z.input<typeof loginSchema>, unknown, Values>({
    resolver: zodResolver(signup ? signupSchema : loginSchema),
    defaultValues: { email: '', password: '' },
  });
  const emailError = form.formState.errors.email
    ? authCopy.login.emailInvalid
    : null;
  const passwordError = form.formState.errors.password
    ? invalidPasswordCopy[variant]
    : null;

  async function perform(action: () => Promise<AuthResult>, email: string) {
    setPending(true);
    setMessage(undefined);
    setError(undefined);
    try {
      const result = await action();
      if (result.status === 'verification-sent') {
        setVerificationEmail(result.email);
        setMessage(authCopy.verificationSent);
      }
      if (result.status === 'reset-sent')
        setMessage(authCopy.resetSent.description(email));
      if (result.status === 'rejected') {
        setError(
          rejectionMessage(result.reason, signup ? 'signup' : 'password'),
        );
      }
    } catch (caught) {
      unstable_rethrow(caught);
      reportError(caught);
      setError(authCopy.rejected.failed);
    } finally {
      setPending(false);
    }
  }

  function requestReset() {
    const email = canonicalEmailSchema.safeParse(form.getValues('email'));
    if (!email.success) {
      form.setError('email', { type: 'validate' }, { shouldFocus: true });
      return;
    }
    void perform(() => sendPasswordReset({ email: email.data }), email.data);
  }

  return (
    <div className="flex flex-col">
      <AuthHeading hero title={copy.title} description={copy.description} />
      {configured ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) =>
            void form.handleSubmit((values) =>
              perform(
                () =>
                  signup
                    ? startSignUp(values)
                    : signInWithPassword({ ...values, returnTo }),
                values.email,
              ),
            )(event)
          }
          noValidate
        >
          <AuthLabel htmlFor="entry-email">{copy.email}</AuthLabel>
          <AuthInput
            id="entry-email"
            type="email"
            autoComplete="email"
            error={Boolean(emailError)}
            {...form.register('email')}
          />
          {emailError && (
            <AuthAlert id={errorIdOf('entry-email')}>{emailError}</AuthAlert>
          )}
          <AuthLabel htmlFor="entry-password">{authCopy.password}</AuthLabel>
          <AuthInput
            id="entry-password"
            type="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            error={Boolean(passwordError)}
            {...form.register('password')}
          />
          {passwordError && (
            <AuthAlert id={errorIdOf('entry-password')}>
              {passwordError}
            </AuthAlert>
          )}
          {error && <AuthAlert>{error}</AuthAlert>}
          {message && <p role="status">{message}</p>}
          <AuthSubmit pending={pending}>
            {signup ? authCopy.signup.continue : authCopy.login.submit}
          </AuthSubmit>
          {!signup && (
            <Button
              type="button"
              variant="link"
              disabled={pending}
              onClick={requestReset}
            >
              {authCopy.reset.requestNew}
            </Button>
          )}
          {verificationEmail && (
            <Button
              type="button"
              variant="link"
              disabled={pending}
              onClick={() =>
                void perform(
                  () => resendVerification(verificationEmail),
                  verificationEmail,
                )
              }
            >
              {authCopy.code.resend}
            </Button>
          )}
        </form>
      ) : (
        <AuthAlert>{authCopy.unavailable}</AuthAlert>
      )}
      <AuthSwitch
        prompt={copy.alternate}
        href={signup ? routes.login : routes.signup}
        label={copy.link}
      />
    </div>
  );
}
