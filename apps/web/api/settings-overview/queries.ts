'use client';

import { useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { settingsOverviewKeys } from './keys';
import { getSettingsOverview } from './requests';

// The org-wide setup counts answer Admins only, so a caller passes whether
// the person is one and a Member never sends the request.
export function useSettingsOverview(isAdmin: boolean) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: settingsOverviewKeys.all(scope),
    enabled: enabled && isAdmin,
    queryFn: ({ signal }) =>
      getSettingsOverview(api, scope.workspaceId, signal),
  });
}
