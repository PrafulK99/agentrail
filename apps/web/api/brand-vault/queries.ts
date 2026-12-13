'use client';
import type { BrandVaultResearchResponse } from '@agentrail/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useWorkspaceScope } from '../workspace-scope';
import { vaultKeys } from './keys';
import {
  useLatestVaultResearchRequest,
  type ResearchRequestBaseline,
} from './mutations';
import { getResearch, getSources, getVault } from './requests';
const RESEARCH_POLL_MS = 5_000;
export function useBrandVault() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: vaultKeys.read(scope, 'vault'),
    enabled,
    queryFn: ({ signal }) => getVault(api, scope.workspaceId, signal),
  });
}
export function useVaultResearch() {
  const { api, scope, enabled } = useWorkspaceScope();
  const cache = useQueryClient();
  const request = useLatestVaultResearchRequest(scope);
  const { userId, orgId, workspaceId } = scope;
  const query = useQuery({
    queryKey: vaultKeys.read(scope, 'research'),
    enabled,
    queryFn: ({ signal }) => getResearch(api, workspaceId, signal),
    refetchInterval: (query) =>
      awaitingRequestedRun(query.state.data?.newestRun, request) ||
      query.state.data?.newestRun?.status === 'running'
        ? RESEARCH_POLL_MS
        : false,
  });
  const status = query.data?.newestRun?.status;
  const runId = query.data?.newestRun?.id;
  const awaitingStart = awaitingRequestedRun(query.data?.newestRun, request);
  useEffect(() => {
    if (awaitingStart || (status !== 'finished' && status !== 'failed')) return;
    const identity = { userId, orgId, workspaceId };
    void cache.invalidateQueries({
      queryKey: vaultKeys.read(identity, 'vault'),
    });
  }, [runId, status, awaitingStart, userId, orgId, workspaceId, cache]);
  return { ...query, awaitingStart };
}
export function useFactSources(factId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: vaultKeys.read(scope, 'sources', factId),
    enabled,
    queryFn: ({ signal }) => getSources(api, scope.workspaceId, factId, signal),
  });
}
function awaitingRequestedRun(
  newestRun: BrandVaultResearchResponse['newestRun'] | undefined,
  request: ResearchRequestBaseline | undefined,
) {
  return (
    request !== undefined &&
    (!newestRun || newestRun.id === request.baselineRunId)
  );
}
