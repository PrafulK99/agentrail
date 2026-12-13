'use client';
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  OrganizationCreateRequest,
  OrganizationRenameRequest,
} from '@agentrail/contracts';
import { useCommand } from '../commands/use-command';
import { contextKeys } from '../context/keys';
import {
  createOrganization,
  renameOrganization,
  leaveOrganization,
} from './requests';
export function useCreateOrganizationMutation() {
  const { execute, ...state } = useCommand();
  return {
    ...state,
    submit: (values: OrganizationCreateRequest) =>
      createOrganization(execute, values),
  };
}
export function useRenameOrganizationMutation(orgId: string) {
  const { execute, ...state } = useCommand();
  const cache = useQueryClient();
  const confirmed =
    useRef<Awaited<ReturnType<typeof renameOrganization>>>(undefined);
  const refreshRunning = useRef(false);
  const [awaitingRefresh, setAwaitingRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>();
  async function finishRefresh() {
    if (!confirmed.current || refreshRunning.current) return;
    refreshRunning.current = true;
    setRefreshing(true);
    setRefreshError(undefined);
    const requiredReads = [
      contextKeys.current,
      contextKeys.organizations,
    ].flatMap((queryKey) =>
      cache
        .getQueryCache()
        .findAll({ queryKey, type: 'active' })
        .map((query) => ({
          query,
          revision: query.state.dataUpdateCount,
        })),
    );
    try {
      const reads = await Promise.allSettled([
        cache.invalidateQueries(
          { queryKey: contextKeys.current },
          { throwOnError: true },
        ),
        cache.invalidateQueries(
          { queryKey: contextKeys.organizations },
          { throwOnError: true },
        ),
      ]);
      const failure = reads.find((read) => read.status === 'rejected');
      if (failure?.status === 'rejected') {
        setRefreshError(failure.reason);
        return;
      }
      // Paused refetches resolve without reading. Require fresh, settled cache data.
      const refreshed =
        requiredReads.length > 0 &&
        requiredReads.every(
          ({ query, revision }) =>
            cache.getQueryCache().get(query.queryHash) === query &&
            query.state.dataUpdateCount > revision &&
            query.state.status === 'success' &&
            query.state.fetchStatus === 'idle' &&
            !query.state.isInvalidated,
        );
      if (!refreshed) {
        setRefreshError(new Error('Organization refresh has not completed'));
        return;
      }
      const result = confirmed.current;
      confirmed.current = undefined;
      setAwaitingRefresh(false);
      return result;
    } finally {
      refreshRunning.current = false;
      setRefreshing(false);
    }
  }
  async function submit(values: OrganizationRenameRequest) {
    // A confirmed write can only resume through the read-only completion action.
    if (confirmed.current) return;
    const result = await renameOrganization(execute, orgId, values);
    if (!result) return;
    confirmed.current = result;
    setAwaitingRefresh(true);
    return finishRefresh();
  }
  return {
    ...state,
    busy: state.busy || refreshing,
    awaitingRefresh,
    refreshError,
    retryRefresh: finishRefresh,
    submit,
  };
}
export function useLeaveOrganizationMutation(orgId: string) {
  const { execute, ...state } = useCommand();
  return {
    ...state,
    submit: () => leaveOrganization(execute, orgId),
  };
}
