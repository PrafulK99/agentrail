'use client';
import { useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { integrationKeys } from './keys';
import { listIntegrations } from './requests';

// Slack, Linear and GitHub, in the page's order, each with the workspace's
// live connection to it.
export function useIntegrations() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: integrationKeys.list(scope),
    enabled,
    queryFn: ({ signal }) => listIntegrations(api, scope.workspaceId, signal),
  });
}
