'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { useSdkSetupAvailability } from '../../api/sdk-setup/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageHeader } from '../../components/layout/page-header';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { CallbackNotice } from '../integrations/callback-notice';
import { sdkSetupCopy as copy } from './copy';
import { GithubAccess } from './github-access';

/**
 * `/journeys/setup`. Shown only while setup is available to the workspace's
 * organization; otherwise the page goes on to Settings · Journeys, as it did
 * before setup existed. A check that failed is a failure, never "not
 * available": the page says so and offers to try again.
 */
export function SdkSetupScreen() {
  const { organization, workspace, role } = useOrganization();
  const availability = useSdkSetupAvailability();
  if (hasBlockingQueryError(availability))
    return (
      <RequestError
        presentation="blocking"
        error={availability.error}
        message={readFailure(availability.error, copy.availabilityFailed)}
        retry={() => void availability.refetch()}
      />
    );
  if (availability.data === undefined)
    return <PageLoading label={copy.loading} />;
  if (!availability.data.available) return <LeaveForJourneySettings />;
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4"
    >
      <PageHeader title={copy.title} description={copy.description} />
      {role === 'admin' ? (
        <>
          {/* A GitHub non-owner's install request comes back here. */}
          <CallbackNotice />
          <GithubAccess />
        </>
      ) : (
        <Alert role="status">
          <AlertDescription>{copy.memberNotice}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function LeaveForJourneySettings() {
  const router = useRouter();
  useEffect(() => {
    router.replace(routes.sources);
  }, [router]);
  return <PageLoading label={copy.loading} />;
}
