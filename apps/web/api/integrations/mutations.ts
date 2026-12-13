'use client';
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import {
  integrationCallbackRequestSchema,
  integrationCallbackResultSchema,
  integrationProviderSchema,
  type IntegrationCallbackRequest,
  type IntegrationConnection,
  type IntegrationProvider,
  type IntegrationReturnTo,
} from '@agentrail/contracts';
import { z } from 'zod';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { sdkSetupKeys } from '../sdk-setup/keys';
import { integrationKeys } from './keys';
import {
  completeConnection,
  createConnectLink,
  disconnectConnection,
} from './requests';

// Asks for the vendor page; nothing is written until the Admin comes back.
// A page that names `returnTo` gets the Admin back to it after the callback.
export function useConnectLink(returnTo?: IntegrationReturnTo) {
  const { api, scope } = useWorkspaceScope();
  return useMutation({
    mutationFn: (provider: IntegrationProvider) =>
      createConnectLink(api, scope.workspaceId, provider, returnTo),
  });
}

export type ConnectionCallback = {
  provider: IntegrationProvider;
  callback: IntegrationCallbackRequest;
};
const connectionCallbackSchema = z.object({
  provider: integrationProviderSchema,
  callback: integrationCallbackRequestSchema,
});

// The callback page waits for this answer, then leaves for the page it
// names. The write is kept in the mutation cache so the page it opens can
// show how it ended, and `onConnected` is given to the mutation itself.
// Both lists are read again however it ends: a lost answer may still have
// connected the account, and the two reads stay from the same moment.
export function useCompleteConnection(
  onConnected: (connection: IntegrationConnection) => void,
) {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return useMutation({
    mutationKey: integrationKeys.callbacks(scope),
    gcTime: Infinity,
    mutationFn: ({ provider, callback }: ConnectionCallback) =>
      completeConnection(api, scope.workspaceId, provider, callback),
    onSuccess: (outcome) => {
      if (outcome.result === 'connected') onConnected(outcome.connection);
    },
    onSettled: () =>
      Promise.all([
        cache.invalidateQueries({ queryKey: integrationKeys.list(scope) }),
      ]),
  });
}

// How the workspace's last callback ended: connected, waiting for a GitHub
// owner, or refused. The callback page waits for the answer before it
// leaves, so the page it opens reads a settled one. Undefined when none was
// posted since the page loaded.
export function useLatestConnectionCallback() {
  const { scope } = useWorkspaceScope();
  const latest = useMutationState({
    filters: { mutationKey: integrationKeys.callbacks(scope) },
    select: (mutation) => mutation.state,
  }).at(-1);
  if (!latest) return undefined;
  const { provider } = connectionCallbackSchema.parse(latest.variables);
  return {
    provider,
    status: latest.status,
    error: latest.error,
    outcome:
      latest.status === 'success'
        ? integrationCallbackResultSchema.parse(latest.data)
        : undefined,
  };
}

export function useDisconnectConnection() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (connectionId: string) =>
      disconnectConnection(api, scope.workspaceId, connectionId),
    // SDK setup reads GitHub through the connection, and its plan is the
    // live connection's.
    [integrationKeys.list(scope), sdkSetupKeys.all(scope)],
  );
}
