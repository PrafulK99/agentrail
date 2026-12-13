'use client';
import { useSession } from '@agentrail/web-auth';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useApi } from '../../lib/auth/use-api';
import { contextKeys } from './keys';
import { getIdentity, getCurrentContext, getOrganizations } from './requests';
export function useIdentity() {
  const api = useApi();
  const { user } = useSession();
  return useQuery({
    queryKey: contextKeys.identityFor(user?.id),
    enabled: Boolean(user),
    queryFn: ({ signal }) => getIdentity(api, signal),
  });
}
export function useCurrentContext() {
  const api = useApi();
  const { user, organizationId } = useSession();
  return useQuery({
    queryKey: contextKeys.currentFor(user?.id, organizationId),
    enabled: Boolean(user),
    queryFn: ({ signal }) => getCurrentContext(api, signal),
    refetchOnWindowFocus: 'always',
  });
}
export function useOrganizations() {
  const api = useApi();
  const { user } = useSession();
  return useInfiniteQuery({
    queryKey: contextKeys.organizationsFor(user?.id),
    enabled: Boolean(user),
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      getOrganizations(api, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
