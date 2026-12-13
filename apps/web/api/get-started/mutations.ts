'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { getStartedKeys } from './keys';
import { closeChecklist } from './requests';

export function useCloseGetStartedMutation() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => closeChecklist(api, scope.workspaceId),
    // A read already in flight, such as a focus refetch, could land after the
    // close and bring the section back.
    onMutate: () =>
      cache.cancelQueries({ queryKey: getStartedKeys.checklist(scope) }),
    onSuccess: (checklist) =>
      cache.setQueryData(getStartedKeys.checklist(scope), checklist),
    // A refused or lost close leaves the section's state unknown; only a
    // fresh read says whether it still shows.
    onError: () =>
      cache.invalidateQueries({ queryKey: getStartedKeys.checklist(scope) }),
  });
}
