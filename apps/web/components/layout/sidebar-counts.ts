'use client';

import { useNewJourneyAlertStops } from '../../api/journey-alerts/queries';
import { useOpenRecommendationCount } from '../../api/recommendations/queries';
import { useTour } from '../../features/tour/tour-context';
import { routes } from '../../lib/routes';

// The two rows that carry a count: Recommendations, how many are open, and
// Alerts, stops first seen since the member last opened it. Alerts is not
// read while a tour runs. A count still loading or that failed to load is
// absent, so its row shows none.
export function useSidebarCounts(): ReadonlyMap<string, number> {
  const { active: inTour } = useTour();
  const openRecommendations = useOpenRecommendationCount();
  const newAlertStops = useNewJourneyAlertStops(!inTour);
  const counts = new Map<string, number>();
  if (openRecommendations !== undefined)
    counts.set(routes.recommendations, openRecommendations);
  if (!inTour && newAlertStops !== undefined)
    counts.set(routes.alerts, newAlertStops);
  return counts;
}
