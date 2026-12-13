import type { JourneyAlertPeriod } from '@agentrail/contracts';
import type { WorkspaceKeyScope } from '../workspace-scope';
import type { JourneyAlertsListFilters } from './requests';

export const journeyAlertKeys = {
  // A workspace's alerts: each tab, period, category and search's read, and
  // below it each stop's.
  all: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['journey-alerts', userId, orgId, workspaceId] as const,
  lists: (scope: WorkspaceKeyScope) =>
    [...journeyAlertKeys.all(scope), 'list'] as const,
  list: (scope: WorkspaceKeyScope, filters: JourneyAlertsListFilters) =>
    [
      ...journeyAlertKeys.lists(scope),
      filters.period,
      filters.tab,
      filters.kind ?? null,
      filters.q,
    ] as const,
  badge: (scope: WorkspaceKeyScope) =>
    [...journeyAlertKeys.all(scope), 'badge'] as const,
  stops: (scope: WorkspaceKeyScope) =>
    [...journeyAlertKeys.all(scope), 'stop'] as const,
  stop: (
    scope: WorkspaceKeyScope,
    stopId: string,
    period: JourneyAlertPeriod,
  ) => [...journeyAlertKeys.stops(scope), stopId, period] as const,
  // The journeys that stopped at a stop, a page at a time.
  stopJourneys: (
    scope: WorkspaceKeyScope,
    stopId: string,
    period: JourneyAlertPeriod,
  ) =>
    [...journeyAlertKeys.all(scope), 'stop-journeys', stopId, period] as const,
  // The Slack channels an Admin picks the alerts channel from.
  slackChannels: ({ userId, orgId, workspaceId }: WorkspaceKeyScope) =>
    ['slack-alert-channels', userId, orgId, workspaceId] as const,
};
