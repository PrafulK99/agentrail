'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  SdkSetupPlanRead,
  SdkSetupPlanView,
  SdkSetupServiceChangeRequest,
  SdkSetupStartRequest,
} from '@agentrail/contracts';
import { ApiError } from '../errors';
import { useWorkspaceScope } from '../workspace-scope';
import { sdkSetupKeys } from './keys';
import {
  addRepository,
  changeService,
  removeRepository,
  scanRepository,
  startAttempts,
} from './requests';

// Every plan write answers with the plan as it now stands, which the page
// shows at once. The plan is read again however the write ends: a write whose
// answer was lost may still have committed, and only a fresh read shows it.
function usePlanWrite<TInput>(
  write: (input: TInput) => Promise<SdkSetupPlanView>,
  onError?: (error: Error) => Promise<void>,
) {
  const { scope } = useWorkspaceScope();
  const cache = useQueryClient();
  const planKey = sdkSetupKeys.plan(scope);
  return useMutation({
    mutationFn: write,
    onSuccess: (plan) =>
      cache.setQueryData<SdkSetupPlanRead>(planKey, { plan }),
    onSettled: async (_plan, error) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: planKey }),
        error && onError?.(error),
      ]);
    },
  });
}

export function useAddSdkSetupRepository() {
  const { api, scope } = useWorkspaceScope();
  return usePlanWrite((githubRepositoryId: string) =>
    addRepository(api, scope.workspaceId, githubRepositoryId),
  );
}

export interface PlanRepositoryRef {
  planId: string;
  repositoryId: string;
}

export function useRemoveSdkSetupRepository() {
  const { api, scope } = useWorkspaceScope();
  return usePlanWrite(({ planId, repositoryId }: PlanRepositoryRef) =>
    removeRepository(api, scope.workspaceId, planId, repositoryId),
  );
}

export function useScanSdkSetupRepository() {
  const { api, scope } = useWorkspaceScope();
  return usePlanWrite(({ planId, repositoryId }: PlanRepositoryRef) =>
    scanRepository(api, scope.workspaceId, planId, repositoryId),
  );
}

export interface ServiceChange {
  planId: string;
  serviceId: string;
  change: SdkSetupServiceChangeRequest;
}

export function useChangeSdkSetupService() {
  const { api, scope } = useWorkspaceScope();
  return usePlanWrite(({ planId, serviceId, change }: ServiceChange) =>
    changeService(api, scope.workspaceId, planId, serviceId, change),
  );
}

export function isSdkSetupWriteAccessMissing(error: unknown) {
  return (
    error instanceof ApiError && error.code === 'SDK_SETUP_WRITE_ACCESS_MISSING'
  );
}

export function useStartSdkSetupAttempts() {
  const { api, scope } = useWorkspaceScope();
  const cache = useQueryClient();
  return usePlanWrite(
    (body: SdkSetupStartRequest) => startAttempts(api, scope.workspaceId, body),
    (error) =>
      isSdkSetupWriteAccessMissing(error)
        ? cache.invalidateQueries({ queryKey: sdkSetupKeys.github(scope) })
        : Promise.resolve(),
  );
}
