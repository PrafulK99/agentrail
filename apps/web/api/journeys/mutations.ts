'use client';

import type { JourneySourceCreateRequest } from '@agentrail/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { settingsOverviewKeys } from '../settings-overview/keys';
import { journeyKeys } from './keys';
import {
  createJourneySource,
  replaceJourneyHashKey,
  revokeJourneySource,
  setJourneySourcePayloadCapture,
} from './requests';

// The answer carries the edge's secret and the workspace's hash key, shown
// this once. It is never put in the query cache, and the mutation is dropped
// as soon as nothing shows it, so the secret lives only as long as the
// dialog that shows it.
export function useCreateJourneySourceMutation() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (input: JourneySourceCreateRequest) =>
      createJourneySource(api, scope.workspaceId, input),
    gcTime: 0,
    onSettled: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: journeyKeys.sources(scope) }),
        cache.invalidateQueries({ queryKey: settingsOverviewKeys.all(scope) }),
      ]);
    },
  });
}

export function useRevokeJourneySourceMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (sourceId: string) => revokeJourneySource(api, scope.workspaceId, sourceId),
    [journeyKeys.sources(scope), settingsOverviewKeys.all(scope)],
  );
}

export function useSetJourneySourcePayloadCaptureMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      sourceId,
      payloadCapture,
    }: {
      sourceId: string;
      payloadCapture: boolean;
    }) =>
      setJourneySourcePayloadCapture(
        api,
        scope.workspaceId,
        sourceId,
        payloadCapture,
      ),
    [journeyKeys.sources(scope)],
  );
}

// The answer carries the workspace's new hash key, kept as a new source's
// secret is: never in the query cache, and only as long as the dialog that
// shows it. No list changes: an edge source shows the key only when made.
export function useReplaceJourneyHashKeyMutation() {
  const { api, scope } = useWorkspaceScope();
  return useMutation({
    mutationFn: () => replaceJourneyHashKey(api, scope.workspaceId),
    gcTime: 0,
  });
}
