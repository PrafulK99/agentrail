'use client';

import { PageSample } from '../tour/page-sample';
import { TourPending } from '../tour/tour-pending';
import { productTourSampleIdPrefix } from '@agentrail/contracts';
import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@agentrail/ui/components/button';
import { ApiError } from '../../api/errors';
import { useJourneyInspection } from '../../api/journeys/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { journeysCopy } from './copy';
import { journeyReturnHref, movedJourneyHref } from './navigation';
import { JourneyInspectionSession } from './journey-inspection';

export function JourneyScreen({ journeyId }: { journeyId: string }) {
  const router = useRouter();
  const sampleRecord = journeyId.startsWith(productTourSampleIdPrefix);
  return (
    <PageSample
      pending={false}
      empty={sampleRecord}
      sampleRecord={sampleRecord}
      exitHref={sampleRecord ? routes.journeys : undefined}
      onExit={() => router.replace(routes.journeys)}
    >
      <JourneyScreenContent journeyId={journeyId} />
    </PageSample>
  );
}

function JourneyScreenContent({ journeyId }: { journeyId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}:${journeyId}`}
      className="contents"
    >
      <StoredJourney journeyId={journeyId} />
    </div>
  );
}

function StoredJourney({ journeyId }: { journeyId: string }) {
  const query = useJourneyInspection(journeyId);
  const params = useSearchParams();
  const back = journeyReturnHref(params.get('return'));
  const inspection = query.data;
  if (query.isPending)
    return (
      <TourPending>
        <PageLoading
          label={journeysCopy.loadingJourney}
          presentation="summary"
        />
      </TourPending>
    );
  if (hasBlockingQueryError(query) || !inspection) {
    const missing =
      query.error instanceof ApiError &&
      (query.error.status === 400 || query.error.status === 404);
    return (
      <div className="flex flex-col items-start gap-3">
        <RequestError
          error={query.error}
          message={readFailure(query.error, journeysCopy.journeyUnavailable)}
          presentation="blocking"
          {...(missing ? {} : { retry: () => void query.refetch() })}
        />
        <Button asChild size="sm" variant="outline">
          <Link href={back}>{journeysCopy.backToList}</Link>
        </Button>
      </div>
    );
  }
  if ('movedTo' in inspection) {
    // A cached move can be out of date: a later run can have moved it again,
    // so only the answer read now says where it went.
    if (query.isFetching)
      return (
        <TourPending>
          <PageLoading
            label={journeysCopy.loadingJourney}
            presentation="summary"
          />
        </TourPending>
      );
    return <MovedJourney journeyId={inspection.movedTo} />;
  }
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4">
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(query.error, journeysCopy.journeyRefreshFailed)}
          presentation="refresh"
          retry={() => void query.refetch()}
        />
      ) : null}
      <JourneyInspectionSession
        incoming={inspection}
        back={back}
        refreshing={query.isFetching}
        refresh={() => void query.refetch()}
      />
    </div>
  );
}

// An old link: the journey it became takes its place in the history.
function MovedJourney({ journeyId }: { journeyId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const href = movedJourneyHref(journeyId, params);
  useEffect(() => {
    router.replace(href);
  }, [router, href]);
  return (
    <TourPending>
      <PageLoading label={journeysCopy.loadingJourney} presentation="summary" />
    </TourPending>
  );
}
