'use client';

import type {
  JourneyAlertsBadgeResponse,
  JourneyAlertsTableResponse,
  JourneyAlertStopState,
} from '@agentrail/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/auth/use-api';
import { useOrganization } from '../../lib/organization-context';
import { contextKeys } from '../context/keys';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { journeyAlertKeys } from './keys';
import {
  clearSlackAlertChannel,
  markJourneyAlertsSeen,
  setJourneyAlertEmails,
  setJourneyAlertStopMuted,
  setJourneyAlertStopState,
  setSlackAlertChannel,
} from './requests';

// Opening the page clears the badge. Only the badge's number changes, so the
// cached reads take it rather than rereading every period's aggregate. A read
// still in flight may carry the old count, so it is read again.
export function useMarkJourneyAlertsSeen() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => markJourneyAlertsSeen(api, scope.workspaceId),
    onSuccess: async () => {
      const listsKey = journeyAlertKeys.lists(scope);
      const badgeKey = journeyAlertKeys.badge(scope);
      cache.setQueriesData<JourneyAlertsTableResponse>(
        { queryKey: listsKey },
        (alerts) =>
          alerts === undefined ? undefined : { ...alerts, newStops: 0 },
      );
      cache.setQueryData<JourneyAlertsBadgeResponse>(badgeKey, { newStops: 0 });
      await Promise.all([
        cache.invalidateQueries({
          queryKey: listsKey,
          predicate: (query) => query.state.fetchStatus === 'fetching',
        }),
        cache.invalidateQueries({
          queryKey: badgeKey,
          predicate: (query) => query.state.fetchStatus === 'fetching',
        }),
      ]);
    },
  });
}

// Muting or marking an alert moves it between the tabs, changes its detail
// and can take it out of the sidebar badge, so the lists, every stop's detail
// and the badge are read again. The open sheet is addressed by the URL, not by
// the list, so it stays open while its row leaves the tab.
function useAlertStatusWrite<TInput>(
  write: (stopId: string, input: TInput) => Promise<unknown>,
) {
  const { scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ stopId, input }: { stopId: string; input: TInput }) =>
      write(stopId, input),
    [
      journeyAlertKeys.lists(scope),
      journeyAlertKeys.stops(scope),
      journeyAlertKeys.badge(scope),
    ],
  );
}

export function useSetJourneyAlertStopState() {
  const { api, scope } = useWorkspaceScope();
  return useAlertStatusWrite((stopId, state: JourneyAlertStopState) =>
    setJourneyAlertStopState(api, scope.workspaceId, stopId, state),
  );
}

export function useSetJourneyAlertStopMuted() {
  const { api, scope } = useWorkspaceScope();
  return useAlertStatusWrite((stopId, muted: boolean) =>
    setJourneyAlertStopMuted(api, scope.workspaceId, stopId, muted),
  );
}

// The signed-in person's own switch; the signed-in context carries it.
export function useSetJourneyAlertEmails() {
  const api = useApi();
  const { organization } = useOrganization();
  return useWorkspaceWrite(
    (enabled: boolean) => setJourneyAlertEmails(api, organization.id, enabled),
    [contextKeys.current],
  );
}

export function useSetSlackAlertChannel() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (channelId: string) =>
      setSlackAlertChannel(api, scope.workspaceId, channelId),
    [journeyAlertKeys.slackChannels(scope)],
  );
}

export function useClearSlackAlertChannel() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    () => clearSlackAlertChannel(api, scope.workspaceId),
    [journeyAlertKeys.slackChannels(scope)],
  );
}
