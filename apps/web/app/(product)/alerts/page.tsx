import { Suspense } from 'react';
import { PageLoading } from '../../../components/feedback/page-loading';
import { AlertsScreen } from '../../../features/journey-alerts/screen';

// The screen reads its period, job and stop from the URL.
export default function AlertsPage() {
  return (
    <Suspense fallback={<PageLoading presentation="summary" />}>
      <AlertsScreen />
    </Suspense>
  );
}
