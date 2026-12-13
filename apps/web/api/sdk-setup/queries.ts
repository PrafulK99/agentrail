'use client';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../errors';
import { useWorkspaceScope } from '../workspace-scope';
import { isLiveAttempt } from './attempt-state';
import { sdkSetupKeys } from './keys';
import {
  getAvailability,
  getGithubAccess,
  getLocalPlan,
  getPlan,
  listRepositories,
} from './requests';

// How often to refresh the plan while a scan or setup attempt is active.
const PLAN_POLL_MS = 5_000;
// The list costs one GitHub call per 100 repositories. It is read again on
// focus once this old, so an Admin who grants the app a repository on
// GitHub's tab sees it on coming back, and not on every tick.
const REPOSITORIES_STALE_MS = 30_000;

// A refusal that reading again will not change: signed out, no longer an
// Admin, or setup no longer available. Polling stops on it.
function refusedForGood(error: Error | null) {
  return (
    error instanceof ApiError &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  );
}

// Not asked inside the product tour, which has no such route.
export function useSdkSetupAvailability(allowed = true) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: sdkSetupKeys.availability(scope),
    enabled: enabled && allowed,
    queryFn: ({ signal }) => getAvailability(api, scope.workspaceId, signal),
  });
}

// Admin only: asked for once the page knows setup is available to an Admin.
export function useSdkSetupGithub(allowed: boolean) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: sdkSetupKeys.github(scope),
    enabled: enabled && allowed,
    queryFn: ({ signal }) => getGithubAccess(api, scope.workspaceId, signal),
  });
}

// Read only with a live GitHub connection that is not paused: the API
// refuses the list for a paused one.
export function useSdkSetupRepositories(allowed: boolean) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: sdkSetupKeys.repositories(scope),
    enabled: enabled && allowed,
    staleTime: REPOSITORIES_STALE_MS,
    queryFn: ({ signal }) => listRepositories(api, scope.workspaceId, signal),
  });
}

// A queued local run stays live until the developer reports or replaces it.
export function useSdkSetupPlan(allowed: boolean) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: sdkSetupKeys.plan(scope),
    enabled: enabled && allowed,
    queryFn: ({ signal }) => getPlan(api, scope.workspaceId, signal),
    refetchInterval: (query) =>
      !refusedForGood(query.state.error) &&
      query.state.data?.plan?.repositories.some(
        (repository) =>
          repository.discovery.status === 'pending' ||
          repository.discovery.status === 'running' ||
          isLiveAttempt(repository.latestAttempt),
      )
        ? PLAN_POLL_MS
        : false,
  });
}

export function useSdkSetupLocalPlan(
  planId: string,
  repositoryId: string,
  allowed: boolean,
) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: sdkSetupKeys.localPlan(scope, planId, repositoryId),
    enabled: enabled && allowed,
    queryFn: ({ signal }) =>
      getLocalPlan(api, scope.workspaceId, planId, repositoryId, signal),
  });
}
