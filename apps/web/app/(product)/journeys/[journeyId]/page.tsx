import { Suspense } from 'react';
import { PageLoading } from '../../../../components/feedback/page-loading';
import { journeysCopy } from '../../../../features/journeys/copy';
import { JourneyScreen } from '../../../../features/journeys/journey-screen';

export default async function JourneyPage({
  params,
}: {
  params: Promise<{ journeyId: string }>;
}) {
  const { journeyId } = await params;
  return (
    <Suspense
      fallback={
        <PageLoading
          label={journeysCopy.loadingJourney}
          presentation="summary"
        />
      }
    >
      {/* Next hands a dynamic segment over still encoded. */}
      <JourneyScreen journeyId={decodeURIComponent(journeyId)} />
    </Suspense>
  );
}
