import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { RecommendationsLoading } from '../../../features/recommendations/recommendations-loading';
import { RecommendationsScreen } from '../../../features/recommendations/screen';
import { routes } from '../../../lib/routes';

// Product steps moved to Analytics › Agent effort, so an old link to that tab
// lands there. Otherwise a shared link can seed the screen.
export default async function RecommendationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tab } = await searchParams;
  if (tab === 'steps' || tab === 'product-steps')
    redirect(routes.effortAnalytics);
  return (
    <Suspense fallback={<RecommendationsLoading />}>
      <RecommendationsScreen />
    </Suspense>
  );
}
