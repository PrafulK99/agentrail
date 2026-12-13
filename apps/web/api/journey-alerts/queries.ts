'use client';

import {
  DEFAULT_JOURNEY_ALERT_PERIOD,
  type JourneyAlertPeriod,
  type JourneyAlertsTableResponse,
  type JourneyAlertStopJourneysResponse,
  type JourneyAlertStopTableResponse,
} from '@agentrail/contracts';
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
} from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { journeyAlertKeys } from './keys';
import {
  getJourneyAlertsBadge,
  getJourneyAlertStop,
  listJourneyAlertStopJourneys,
  listJourneyAlerts,
  listSlackAlertChannels,
  type JourneyAlertsListFilters,
} from './requests';

// The page's period when none is picked: the one the badge counts within.
export const DEFAULT_ALERTS_PERIOD = DEFAULT_JOURNEY_ALERT_PERIOD;
// Alerts passes run every 15 minutes; keeping responses fresh for 60s prevents
// redundant multi-query refetches when toggling periods or refocusing tabs.
const ALERTS_STALE_MS = 60_000;

function hasKeyPrefix(
  prefix: readonly unknown[],
  previousQuery: { readonly queryKey: readonly unknown[] } | undefined,
): boolean {
  return (
    previousQuery !== undefined &&
    prefix.every((part, index) => previousQuery.queryKey[index] === part)
  );
}

export function useJourneyAlerts(filters: JourneyAlertsListFilters) {
  const { api, scope, enabled } = useWorkspaceScope();
  const listPrefix = journeyAlertKeys.lists(scope);
  return useQuery<JourneyAlertsTableResponse>({
    queryKey: journeyAlertKeys.list(scope, filters),
    enabled,
    staleTime: ALERTS_STALE_MS,
    placeholderData: (previous, previousQuery) =>
      hasKeyPrefix(listPrefix, previousQuery) ? previous : undefined,
    queryFn: ({ signal }) =>
      listJourneyAlerts(api, scope.workspaceId, filters, signal),
  });
}

// The sidebar badge: alerts stored since this member last opened Alerts that
// the default period's Open tab lists.
export function useNewJourneyAlertStops(show = true) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: journeyAlertKeys.badge(scope),
    enabled: show && enabled,
    staleTime: ALERTS_STALE_MS,
    queryFn: ({ signal }) =>
      getJourneyAlertsBadge(api, scope.workspaceId, signal),
    select: (badge) => badge.newStops,
  }).data;
}

export function useJourneyAlertStop(
  stopId: string,
  period: JourneyAlertPeriod,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  const stopPrefix = [...journeyAlertKeys.stops(scope), stopId] as const;
  return useQuery<JourneyAlertStopTableResponse>({
    queryKey: journeyAlertKeys.stop(scope, stopId, period),
    enabled,
    staleTime: ALERTS_STALE_MS,
    placeholderData: (previous, previousQuery) =>
      hasKeyPrefix(stopPrefix, previousQuery) ? previous : undefined,
    queryFn: ({ signal }) =>
      getJourneyAlertStop(api, scope.workspaceId, stopId, period, signal),
  });
}

// A page of the journeys that stopped at a stop; "Show more" reads the next.
export function useJourneyAlertStopJourneys(
  stopId: string,
  period: JourneyAlertPeriod,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  const stopJourneysPrefix = [
    ...journeyAlertKeys.all(scope),
    'stop-journeys',
    stopId,
  ] as const;
  return useInfiniteQuery<
    JourneyAlertStopJourneysResponse,
    Error,
    InfiniteData<JourneyAlertStopJourneysResponse, string>,
    ReturnType<typeof journeyAlertKeys.stopJourneys>,
    string
  >({
    queryKey: journeyAlertKeys.stopJourneys(scope, stopId, period),
    enabled,
    staleTime: ALERTS_STALE_MS,
    placeholderData: (previous, previousQuery) =>
      hasKeyPrefix(stopJourneysPrefix, previousQuery) ? previous : undefined,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listJourneyAlertStopJourneys(
        api,
        scope.workspaceId,
        stopId,
        period,
        pageParam,
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

// Only an Admin may list the channels, and only once Slack is connected: the
// screen mounts its reader only then.
export function useSlackAlertChannels() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: journeyAlertKeys.slackChannels(scope),
    enabled,
    queryFn: ({ signal }) =>
      listSlackAlertChannels(api, scope.workspaceId, signal),
  });
}
