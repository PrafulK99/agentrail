import { Suspense } from 'react';
import { PageLoading } from '../../../components/feedback/page-loading';
import { prChecksCopy } from '../../../features/pr-checks/copy';
import { PrChecksScreen } from '../../../features/pr-checks/screen';

// The screen reads its filters from the URL.
export default function PrChecksPage() {
  return (
    <Suspense
      fallback={
        <PageLoading label={prChecksCopy.loading} presentation="table" />
      }
    >
      <PrChecksScreen />
    </Suspense>
  );
}
