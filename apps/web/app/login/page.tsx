import type { Metadata } from 'next';

import { AuthFrame } from '../../features/auth/auth-frame';
import { authCopy } from '../../features/auth/copy';
import { authEntry } from '../../features/auth/entry-gate';
import { SignInScreen } from '../../features/auth/sign-in-screen';
import { routes } from '../../lib/routes';

export const metadata: Metadata = {
  title: authCopy.login.action,
  description: authCopy.login.description,
  alternates: { canonical: routes.login },
};

export default async function LoginPage() {
  const entry = await authEntry();
  return (
    <AuthFrame>
      <SignInScreen returnTo={entry.returnTo} configured={entry.configured} />
    </AuthFrame>
  );
}
