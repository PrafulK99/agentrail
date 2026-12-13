'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { simulationAnalyticsKeys } from '../simulation-analytics/keys';
import { recommendationKeys } from './keys';
import {
  getRecommendation,
  muteRecommendation,
  recheckRecommendation,
  unmuteRecommendation,
} from './requests';

// Muting or unmuting moves a recommendation between statuses and changes its
// detail and the sidebar's open count, so every recommendation read (list,
// detail and badge all sit under `all`) is read again; so are the steps heat
// map's reads, whose Fixed markers and recommendations at a cell's places
// follow each recommendation's status.
export function useMuteRecommendationMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (id: string) => muteRecommendation(api, scope.workspaceId, id),
    [
      recommendationKeys.all(scope),
      [...simulationAnalyticsKeys.all(scope), 'efficiency'],
      [...simulationAnalyticsKeys.all(scope), 'places'],
    ],
  );
}

export function useUnmuteRecommendationMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (id: string) => unmuteRecommendation(api, scope.workspaceId, id),
    [
      recommendationKeys.all(scope),
      [...simulationAnalyticsKeys.all(scope), 'efficiency'],
      [...simulationAnalyticsKeys.all(scope), 'places'],
    ],
  );
}

// The copy prompt is part of the detail: the cached detail is used when it is
// there, otherwise it is read once and kept for the sheet.
export function useRecommendationPrompt() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return (id: string) =>
    cache
      .fetchQuery({
        queryKey: recommendationKeys.detail(scope, id),
        queryFn: ({ signal }) =>
          getRecommendation(api, scope.workspaceId, id, signal),
      })
      .then((detail) => detail.prompt);
}

// Starting a Recheck changes the row and its detail.
export function useRecheckRecommendationMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (id: string) => recheckRecommendation(api, scope.workspaceId, id),
    [recommendationKeys.all(scope)],
  );
}
