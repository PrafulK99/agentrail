'use client';

import type { ApiKeyCreateRequest } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { apiKeyKeys } from './keys';
import { createApiKey, revokeApiKey } from './requests';

export function useCreateApiKeyMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: ApiKeyCreateRequest) => createApiKey(api, scope.workspaceId, input),
    [apiKeyKeys.all(scope)],
  );
}

export function useRevokeApiKeyMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (apiKeyId: string) => revokeApiKey(api, scope.workspaceId, apiKeyId),
    [apiKeyKeys.all(scope)],
  );
}
