'use client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useSession } from '@agentrail/web-auth';
import { useApi } from '../../lib/auth/use-api';
import { useOrganization } from '../../lib/organization-context';
import { agentAccessKeys } from './keys';
import { getAgentAccess, getAgentSetup, listMyConnectedApps } from './requests';

export function useAgentSetup() {
  const { user } = useSession();
  const api = useApi();
  return useQuery({
    queryKey: agentAccessKeys.setup(user?.id),
    queryFn: ({ signal }) => getAgentSetup(api, signal),
  });
}

/** Whether the organization lets agents act for its people. */
export function useAgentAccess() {
  const { organization } = useOrganization();
  const { user } = useSession();
  const api = useApi();
  return useQuery({
    queryKey: agentAccessKeys.access(user?.id, organization.id),
    queryFn: ({ signal }) => getAgentAccess(api, organization.id, signal),
  });
}

export function useMyConnectedApps() {
  const { organization } = useOrganization();
  const { user } = useSession();
  const api = useApi();
  return useInfiniteQuery({
    queryKey: agentAccessKeys.myConnections(user?.id, organization.id),
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listMyConnectedApps(api, organization.id, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
