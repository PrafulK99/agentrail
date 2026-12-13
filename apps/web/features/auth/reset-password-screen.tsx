'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff } from 'lucide-react';
import { unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { resetPassword } from '../../lib/auth/credentials';
import { routes } from '../../lib/routes';
import {
  AuthAlert,
  AuthHeading,
  AuthInput,
  AuthLabel,
  AuthSubmit,
  errorIdOf,
} from './auth-fields';
import { authCopy } from './copy';
import { rejectionMessage } from './rejection';

const resetSchema = z
  .object({
    password: z.string().min(8).max(256),
    confirm: z.string().min(1).max(256),
  })
  .refine((values) => values.password === values.confirm, {
    path: ['confirm'],
  });
type ResetValues = z.output<typeof resetSchema>;

export function ResetPasswordScreen({ configured }: { configured: boolean }) {
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [expired, setExpired] = useState(false);
  const form = useForm<z.input<typeof resetSchema>, unknown, ResetValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { password: '', confirm: '' },
  });
  const passwordError = form.formState.errors.password
    ? authCopy.reset.short
    : error;
  const confirmError = form.formState.errors.confirm
    ? authCopy.reset.mismatch
    : undefined;

  if (!configured) {
    return (
      <div className="flex flex-col gap-8">
        <AuthHeading
          title={authCopy.reset.title}
          description={authCopy.reset.description}
        />
        <AuthAlert>{authCopy.unavailable}</AuthAlert>
      </div>
    );
  }

  async function submit(values: ResetValues) {
    setPending(true);
    setError(undefined);
    try {
      const result = await resetPassword({ password: values.password });
      setPending(false);
      if (result.status !== 'rejected') return;
      setExpired(result.reason === 'expired');
      setError(rejectionMessage(result.reason, 'password'));
    } catch (caught) {
      unstable_rethrow(caught);
      setPending(false);
      setError(authCopy.rejected.failed);
      reportError(caught);
    }
  }

  return (
    <form
      onSubmit={(event) => void form.handleSubmit(submit)(event)}
      className="flex flex-col gap-7"
      noValidate
    >
      <AuthHeading
        title={authCopy.reset.title}
        description={authCopy.reset.description}
      />
      <div className="flex flex-col gap-2">
        <AuthLabel htmlFor="reset-password">
          {authCopy.reset.password}
        </AuthLabel>
        <div className="relative">
          <AuthInput
            id="reset-password"
            type={visible ? 'text' : 'password'}
            autoComplete="new-password"
            autoFocus
            placeholder={authCopy.reset.passwordPlaceholder}
            className="pr-12"
            error={Boolean(passwordError)}
            {...form.register('password')}
          />
          <button
            type="button"
            aria-label={
              visible
                ? authCopy.login.hidePassword
                : authCopy.login.showPassword
            }
            onClick={() => setVisible((current) => !current)}
            className="absolute top-1/2 right-4 -translate-y-1/2"
          >
            {visible ? (
              <EyeOff
                aria-hidden="true"
                className="size-[18px] text-[var(--color-icon-secondary)]"
              />
            ) : (
              <Eye
                aria-hidden="true"
                className="size-[18px] text-[var(--color-icon-secondary)]"
              />
            )}
          </button>
        </div>
        {passwordError ? (
          <AuthAlert id={errorIdOf('reset-password')}>
            {passwordError}
          </AuthAlert>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <AuthLabel htmlFor="reset-password-confirm">
          {authCopy.reset.confirm}
        </AuthLabel>
        <div className="relative">
          <AuthInput
            id="reset-password-confirm"
            type={visible ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder={authCopy.reset.confirmPlaceholder}
            className="pr-12"
            error={Boolean(confirmError)}
            {...form.register('confirm')}
          />
          <button
            type="button"
            aria-label={
              visible ? authCopy.reset.hideConfirm : authCopy.reset.showConfirm
            }
            onClick={() => setVisible((current) => !current)}
            className="absolute top-1/2 right-4 -translate-y-1/2"
          >
            {visible ? (
              <EyeOff
                aria-hidden="true"
                className="size-[18px] text-[var(--color-icon-secondary)]"
              />
            ) : (
              <Eye
                aria-hidden="true"
                className="size-[18px] text-[var(--color-icon-secondary)]"
              />
            )}
          </button>
        </div>
        {confirmError ? (
          <AuthAlert id={errorIdOf('reset-password-confirm')}>
            {confirmError}
          </AuthAlert>
        ) : null}
      </div>
      <AuthSubmit pending={pending}>{authCopy.reset.action}</AuthSubmit>
      <p className="text-center text-[14px]">
        <Link
          href={routes.login}
          className="font-medium text-[var(--color-text-accent)]"
        >
          {expired ? authCopy.reset.requestNew : authCopy.reset.back}
        </Link>
      </p>
    </form>
  );
}

export function ResetPasswordMissing() {
  return (
    <div className="flex flex-col gap-8">
      <AuthHeading title={authCopy.reset.title} />
      <AuthAlert>{authCopy.reset.missing}</AuthAlert>
      <p className="text-center text-[14px]">
        <Link
          href={routes.login}
          className="font-medium text-[var(--color-text-accent)]"
        >
          {authCopy.reset.requestNew}
        </Link>
      </p>
    </div>
  );
}
