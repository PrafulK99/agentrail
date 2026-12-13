import type { Metadata } from 'next';

import { AuthErrorScreen } from '../../../features/auth/auth-error-screen';
import { AuthFrame } from '../../../features/auth/auth-frame';
import { authCopy } from '../../../features/auth/copy';
import { routes } from '../../../lib/routes';

export const metadata: Metadata = {
  title: authCopy.error.title,
  description: authCopy.error.description,
  alternates: { canonical: routes.authError },
};

export default function AuthErrorPage() {
  return (
    <AuthFrame>
      <AuthErrorScreen />
    </AuthFrame>
  );
}
