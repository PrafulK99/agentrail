'use client';

import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from '@agentrail/web-auth';
import { hasBlockingQueryError } from '../../api/query-state';
import { useIdentity } from '../../api/context/queries';
import { useSetupProgress } from '../../api/setup/queries';
import { PageLoading } from '../../components/feedback/page-loading';
import { AccountMenu } from '../../components/layout/account-menu';
import { EntryLayout } from '../../components/layout/entry-layout';
import { ContextProvider } from '../context/provider';
import { SetupScreen } from '../setup/screen';
import { SetupFrame } from '../setup/setup-frame';
import { onboardingDestination } from './destination';
import { OnboardingScreen } from './screen';

/** `connectPending`: an app's approval waits for this person (`/connect`). */
export function OnboardingEntry({
  connectPending,
}: {
  connectPending: boolean;
}) {
  const { organizationId } = useSession();
  const creatingNew = useSearchParams().get('new') === '1';
  const decision = onboardingDestination({
    organizationSelected: Boolean(organizationId),
    creatingNew,
    progressSettled: false,
    progress: undefined,
    canCreate: undefined,
  });
  if (decision.kind === 'create')
    return <CreateOrganizationFrame connectPending={connectPending} />;
  return (
    <ContextProvider loading={<PageLoading presentation="summary" />}>
      <OrganizationOnboarding />
    </ContextProvider>
  );
}

function CreateOrganizationFrame({
  connectPending,
}: {
  connectPending: boolean;
}) {
  return (
    <EntryLayout presentation="fill" account={<AccountMenu />}>
      <OnboardingScreen connectPending={connectPending} />
    </EntryLayout>
  );
}

function OrganizationOnboarding() {
  const router = useRouter();
  const progress = useSetupProgress();
  const identity = useIdentity();
  const decision = onboardingDestination({
    organizationSelected: true,
    creatingNew: false,
    progressSettled: !progress.isPending,
    progress: hasBlockingQueryError(progress) ? undefined : progress.data,
    canCreate: identity.isPending
      ? undefined
      : identity.data?.canCreateOrganization === true,
  });
  const target = decision.kind === 'redirect' ? decision.to : undefined;
  useEffect(() => {
    if (target) router.replace(target);
  }, [router, target]);
  if (decision.kind === 'tools' || decision.kind === 'unavailable') {
    return (
      <SetupFrame>
        <SetupScreen />
      </SetupFrame>
    );
  }
  return <PageLoading presentation="summary" />;
}
