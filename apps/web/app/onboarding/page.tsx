import { Suspense } from 'react';
import { withSession } from '@edition/auth-adapter';
import { redirect } from 'next/navigation';
import { PageLoading } from '../../components/feedback/page-loading';
import { connectReturnPending } from '../../features/connect/return.server';
import { OnboardingEntry } from '../../features/onboarding/entry';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../lib/routes';

export default async function OnboardingPage() {
  if (!authIsConfigured() || !(await withSession()).user)
    redirect(routes.login);
  return (
    <Suspense fallback={<PageLoading presentation="summary" />}>
      <OnboardingEntry connectPending={await connectReturnPending()} />
    </Suspense>
  );
}
