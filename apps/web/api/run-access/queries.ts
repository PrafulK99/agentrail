'use client';
import { useInfiniteQuery, useQuery, type Query } from '@tanstack/react-query';
import type { AccessReadResponse } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { runAccessKeys } from './keys';
import {
  getAccess,
  getCredentialSurfaces,
  listTestCredentials,
} from './requests';
export function useTestCredentials() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: runAccessKeys.list(scope),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listTestCredentials(api, scope.workspaceId, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
export function useCredentialSurfaces() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: runAccessKeys.surfaces(scope),
    enabled,
    queryFn: ({ signal }) =>
      getCredentialSurfaces(api, scope.workspaceId, signal),
  });
}

/**
 * Where getting in stands. Only an Admin may read it, so a member's screen
 * never asks. `pollMs` asks again while a shared login or an invitation is
 * being checked; a failed read stops asking until it is retried, because
 * asking again every few seconds does not fix a refusal.
 */
export function useAccess({
  enabled,
  pollMs,
  pollInBackground,
}: {
  enabled: boolean;
  pollMs: number | false;
  pollInBackground: boolean;
}) {
  const { api, scope, enabled: signedIn } = useWorkspaceScope();
  return useQuery({
    queryKey: runAccessKeys.access(scope),
    enabled: signedIn && enabled,
    retry: false,
    refetchInterval: (query: Query<AccessReadResponse>) =>
      query.state.status === 'error' ? false : pollMs,
    refetchIntervalInBackground: pollInBackground,
    queryFn: ({ signal }) => getAccess(api, scope.workspaceId, signal),
  });
}
