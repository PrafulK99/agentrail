import { Suspense } from 'react';
import { PageLoading } from '../../../components/feedback/page-loading';
import { sessionReplayCopy } from '../../../features/session-replay/copy';
import { SessionReplayScreen } from '../../../features/session-replay/screen';

// The screen reads its filters, search and page from the URL.
export default function SessionReplayPage() {
  return (
    <Suspense
      fallback={
        <PageLoading label={sessionReplayCopy.loading} presentation="table" />
      }
    >
      <SessionReplayScreen />
    </Suspense>
  );
}
