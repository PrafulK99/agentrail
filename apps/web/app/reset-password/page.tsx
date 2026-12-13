import { redirect } from 'next/navigation';
import type { Metadata } from 'next';

import { AuthFrame } from '../../features/auth/auth-frame';
import { authCopy } from '../../features/auth/copy';
import { readResetToken } from '../../features/auth/reset-intent.server';
import {
  ResetPasswordMissing,
  ResetPasswordScreen,
} from '../../features/auth/reset-password-screen';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../lib/routes';

export const metadata: Metadata = {
  title: authCopy.reset.title,
  description: authCopy.reset.description,
  alternates: { canonical: routes.resetPassword },
};

// The token arrives through /reset-password/open, which keeps it in a
// sealed cookie; it is never read from this page's URL.
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token: linkToken } = await searchParams;
  if (typeof linkToken === 'string')
    redirect(
      `${routes.resetPasswordOpen}?token=${encodeURIComponent(linkToken)}`,
    );
  const configured = authIsConfigured();
  const token = configured ? await readResetToken() : null;
  return (
    <AuthFrame>
      {token || !configured ? (
        <ResetPasswordScreen configured={configured} />
      ) : (
        <ResetPasswordMissing />
      )}
    </AuthFrame>
  );
}
