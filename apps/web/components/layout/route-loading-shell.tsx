'use client';

import { usePathname } from 'next/navigation';
import { RecommendationsLoading } from '../../features/recommendations/recommendations-loading';
import { LoadingShell } from './loading-shell';
import { routeLoadingFrame } from './route-loading-frame';

export function RouteLoadingShell() {
  const frame = routeLoadingFrame(usePathname());
  const shell = {
    heading: frame.heading,
    presentation: frame.presentation,
    ...(frame.section ? { section: frame.section } : {}),
  };
  if (frame.page === 'recommendations') {
    return (
      <LoadingShell {...shell}>
        <RecommendationsLoading />
      </LoadingShell>
    );
  }
  return <LoadingShell {...shell} />;
}
