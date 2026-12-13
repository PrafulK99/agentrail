import { redirect } from 'next/navigation';
import { AuthFrame } from '../../features/auth/auth-frame';
import { AuthHeading, AuthSubmit } from '../../features/auth/auth-fields';
import { authCopy } from '../../features/auth/copy';
import { authIsConfigured } from '@edition/auth-config.server';
import { verifyEmail } from '../../lib/auth/credentials';
import { routes } from '../../lib/routes';

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  if (
    !authIsConfigured() ||
    typeof token !== 'string' ||
    !token ||
    token.length > 256
  )
    redirect(routes.authError);
  async function verify() {
    'use server';
    if (typeof token !== 'string') redirect(routes.authError);
    const result = await verifyEmail(token);
    if (result.status !== 'verified') redirect(routes.authError);
    redirect(routes.login);
  }
  return (
    <AuthFrame>
      <AuthHeading title={authCopy.verifyEmail} />
      <form action={verify}>
        <AuthSubmit>{authCopy.verifyEmail}</AuthSubmit>
      </form>
    </AuthFrame>
  );
}
