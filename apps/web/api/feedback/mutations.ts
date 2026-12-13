'use client';

import type {
  FeedbackProjectCreateRequest,
  FeedbackProjectStatus,
  FeedbackProjectUpdateRequest,
} from '@agentrail/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { feedbackKeys } from './keys';
import {
  createFeedbackPlacement,
  createFeedbackProject,
  createFeedbackSigningSecret,
  deleteFeedbackProject,
  removeFeedbackPlacement,
  revokeFeedbackSigningSecret,
  setFeedbackProjectStatus,
  updateFeedbackProject,
} from './requests';

export function useCreateFeedbackProjectMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: FeedbackProjectCreateRequest) =>
      createFeedbackProject(api, scope.workspaceId, input),
    [feedbackKeys.all(scope)],
  );
}

export function useUpdateFeedbackProjectMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      projectId,
      input,
    }: {
      projectId: string;
      input: FeedbackProjectUpdateRequest;
    }) => updateFeedbackProject(api, scope.workspaceId, projectId, input),
    [feedbackKeys.all(scope)],
  );
}

export function useFeedbackProjectStatusMutation(projectId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (status: FeedbackProjectStatus) =>
      setFeedbackProjectStatus(api, scope.workspaceId, projectId, status),
    [feedbackKeys.all(scope)],
  );
}

// Only the list is read again: the deleted project's own queries would answer
// 404 and replace its page before the delete could report success and leave.
export function useDeleteFeedbackProjectMutation(projectId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    () => deleteFeedbackProject(api, scope.workspaceId, projectId),
    [feedbackKeys.lists(scope)],
  );
}

// The answer carries the secret, shown this once. It is never put
// in the query cache, and the mutation is dropped as soon as nothing shows
// it, so the secret lives only as long as the dialog that shows it.
export function useCreateFeedbackSigningSecretMutation(projectId: string) {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () =>
      createFeedbackSigningSecret(api, scope.workspaceId, projectId),
    gcTime: 0,
    onSettled: () =>
      cache.invalidateQueries({
        queryKey: feedbackKeys.secrets(scope, projectId),
      }),
  });
}

export function useRevokeFeedbackSigningSecretMutation(projectId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (secretId: string) =>
      revokeFeedbackSigningSecret(api, scope.workspaceId, projectId, secretId),
    [feedbackKeys.secrets(scope, projectId)],
  );
}

export function useCreateFeedbackPlacementMutation(projectId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (label: string) =>
      createFeedbackPlacement(api, scope.workspaceId, projectId, label),
    [feedbackKeys.placements(scope, projectId)],
  );
}

export function useRemoveFeedbackPlacementMutation(projectId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (placementId: string) =>
      removeFeedbackPlacement(api, scope.workspaceId, projectId, placementId),
    [feedbackKeys.placements(scope, projectId)],
  );
}
