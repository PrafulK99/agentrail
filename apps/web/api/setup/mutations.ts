'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OnboardingStep } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { setupKeys } from './keys';
import { advanceSetup, dismissReadyNotice } from './requests';

export function useDismissReadyNoticeMutation() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => dismissReadyNotice(api, scope.workspaceId),
    // A progress read already in flight, such as a focus refetch, could land
    // after the close and bring the notice back.
    onMutate: () =>
      cache.cancelQueries({ queryKey: setupKeys.progress(scope) }),
    onSuccess: (progress) =>
      cache.setQueryData(setupKeys.progress(scope), progress),
    // A refused or lost close leaves the notice's state unknown; only a fresh
    // read says whether it still shows.
    onError: () =>
      cache.invalidateQueries({ queryKey: setupKeys.progress(scope) }),
  });
}

export function useAdvanceSetupMutation() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (step: OnboardingStep | undefined) =>
      advanceSetup(api, scope.workspaceId, step),
    onSuccess: (progress) =>
      cache.setQueryData(setupKeys.progress(scope), progress),
    // A refused or lost advance leaves the step unknown; only a fresh read
    // says where the flow is.
    onError: () =>
      cache.invalidateQueries({ queryKey: setupKeys.progress(scope) }),
  });
}
