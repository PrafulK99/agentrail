import type { Metadata } from 'next';

import { AuthFrame } from '../../features/auth/auth-frame';
import { authCopy } from '../../features/auth/copy';
import { authEntry } from '../../features/auth/entry-gate';
import { SignUpScreen } from '../../features/auth/sign-up-screen';
import { routes } from '../../lib/routes';

export const metadata: Metadata = {
  title: authCopy.signup.action,
  description: authCopy.signup.description,
  alternates: { canonical: routes.signup },
};

export default async function SignupPage() {
  const entry = await authEntry();
  return (
    <AuthFrame>
      <SignUpScreen returnTo={entry.returnTo} configured={entry.configured} />
    </AuthFrame>
  );
}
