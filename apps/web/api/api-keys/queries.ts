'use client';

import { useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { apiKeyKeys } from './keys';
import { listApiKeys } from './requests';

export function useApiKeysQuery(enabledOverride = true) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: apiKeyKeys.list(scope),
    enabled: enabled && enabledOverride,
    queryFn: ({ signal }) => listApiKeys(api, scope.workspaceId, signal),
  });
}
