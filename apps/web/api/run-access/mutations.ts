'use client';
import { useRef } from 'react';
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import type { TestCredentialPutRequest } from '@agentrail/contracts';
import { z } from 'zod';
import { isUnconfirmedWrite } from '../errors';
import { useWorkspaceScope } from '../workspace-scope';
import { runAccessKeys } from './keys';
import {
  deleteTestCredential,
  dismissSignUpAsk,
  putTestCredential,
  startGettingIn,
} from './requests';

const writeMetadataSchema = z.object({
  surfaceEntityId: z.string(),
  action: z.enum(['save', 'remove']),
});
type WriteMetadata = z.infer<typeof writeMetadataSchema>;

export function useCredentialWrites() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  // Only the request in flight owns the secret. TanStack's retained variables
  // contain the target and action; retry cannot replay the consumed payload.
  const payload = useRef<TestCredentialPutRequest | null>(null);
  const mutation = useMutation({
    mutationKey: runAccessKeys.writes(scope),
    gcTime: Infinity,
    retry: false,
    mutationFn: async (metadata: WriteMetadata) => {
      if (metadata.action === 'remove')
        return deleteTestCredential(
          api,
          scope.workspaceId,
          metadata.surfaceEntityId,
        );
      const input = payload.current;
      payload.current = null;
      if (!input) throw new Error('Credential payload already consumed');
      return putTestCredential(
        api,
        scope.workspaceId,
        metadata.surfaceEntityId,
        input,
      );
    },
    // A stored login also asks getting in to try it, so the access read
    // moves on.
    onSettled: () =>
      Promise.all([
        cache.invalidateQueries({ queryKey: runAccessKeys.list(scope) }),
        cache.invalidateQueries({ queryKey: runAccessKeys.access(scope) }),
      ]),
  });
  const writes = useMutationState({
    filters: { mutationKey: runAccessKeys.writes(scope) },
    select: (item) =>
      item.state.status === 'idle'
        ? null
        : {
            metadata: writeMetadataSchema.parse(item.state.variables),
            pending: item.state.status === 'pending',
            uncertain:
              item.state.status === 'error' &&
              isUnconfirmedWrite(item.state.error),
          },
  });
  return {
    error: mutation.error,
    pending: mutation.isPending,
    locked: (surfaceEntityId: string) =>
      writes.some(
        (write) =>
          write?.metadata.surfaceEntityId === surfaceEntityId &&
          (write.pending || write.uncertain),
      ),
    uncertain: (surfaceEntityId: string) =>
      writes.some(
        (write) =>
          write?.metadata.surfaceEntityId === surfaceEntityId &&
          write.uncertain,
      ),
    save: (
      surfaceEntityId: string,
      input: TestCredentialPutRequest,
      onSuccess: () => void,
    ) => {
      payload.current = input;
      mutation.mutate({ surfaceEntityId, action: 'save' }, { onSuccess });
    },
    remove: (surfaceEntityId: string, onSuccess: () => void) =>
      mutation.mutate({ surfaceEntityId, action: 'remove' }, { onSuccess }),
  };
}

export function useDismissSignUpAsk() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => dismissSignUpAsk(api, scope.workspaceId),
    // A read already in flight could land after the close and bring the ask
    // back.
    onMutate: () =>
      cache.cancelQueries({ queryKey: runAccessKeys.access(scope) }),
    onSuccess: (access) =>
      cache.setQueryData(runAccessKeys.access(scope), access),
    // A refused or lost close leaves the ask's state unknown; only a fresh
    // read says whether it still shows.
    onError: () =>
      cache.invalidateQueries({ queryKey: runAccessKeys.access(scope) }),
  });
}

/**
 * "I've sent the invite", or "Try again" after an error of ours. `onSent`
 * runs on the mutation, not on one call, so it still runs when the read
 * moves on first and the screen that sent it has gone.
 */
export function useStartGettingIn(onSent: () => void) {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => startGettingIn(api, scope.workspaceId),
    onSuccess: onSent,
    onSettled: () =>
      cache.invalidateQueries({ queryKey: runAccessKeys.access(scope) }),
  });
}
