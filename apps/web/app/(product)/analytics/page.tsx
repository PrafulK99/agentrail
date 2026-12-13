import { Suspense } from 'react';
import { PageLoading } from '../../../components/feedback/page-loading';
import { AnalyticsViews } from '../../../features/agent-tools/analytics-views';
import { analyticsScreenCopy as copy } from '../../../features/simulation-analytics/screen-copy';
export default function AnalyticsPage() {
  return (
    <Suspense
      fallback={<PageLoading label={copy.loading} presentation="summary" />}
    >
      <AnalyticsViews />
    </Suspense>
  );
}
