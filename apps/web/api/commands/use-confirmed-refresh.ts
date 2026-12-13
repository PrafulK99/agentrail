'use client';
import { useRef, useState } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

// A command result is confirmed before its active read models are complete.
// Keep that result outside the command journal so retry never repeats a write.
export function useConfirmedRefresh<T>(queryKeys: readonly QueryKey[]) {
  const cache = useQueryClient();
  const confirmed = useRef<T | undefined>(undefined);
  const running = useRef(false);
  const [awaitingRefresh, setAwaitingRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>();
  async function retryRefresh() {
    if (confirmed.current === undefined || running.current) return;
    running.current = true;
    setRefreshing(true);
    setRefreshError(undefined);
    const requiredReads = queryKeys.flatMap((queryKey) =>
      cache
        .getQueryCache()
        .findAll({ queryKey, type: 'active' })
        .map((query) => ({
          query,
          revision: query.state.dataUpdateCount,
        })),
    );
    try {
      const reads = await Promise.allSettled(
        queryKeys.map((queryKey) =>
          cache.invalidateQueries({ queryKey }, { throwOnError: true }),
        ),
      );
      const failure = reads.find((read) => read.status === 'rejected');
      if (failure?.status === 'rejected') {
        setRefreshError(failure.reason);
        return;
      }
      // Query Core resolves paused fetches. Verify actual completed reads.
      if (
        !requiredReads.length ||
        !requiredReads.every(
          ({ query, revision }) =>
            cache.getQueryCache().get(query.queryHash) === query &&
            query.state.dataUpdateCount > revision &&
            query.state.status === 'success' &&
            query.state.fetchStatus === 'idle' &&
            !query.state.isInvalidated,
        )
      ) {
        setRefreshError(
          new Error('Confirmed command refresh has not completed'),
        );
        return;
      }
      const result = confirmed.current;
      confirmed.current = undefined;
      setAwaitingRefresh(false);
      return result;
    } finally {
      running.current = false;
      setRefreshing(false);
    }
  }
  function confirm(result: T) {
    confirmed.current = result;
    setAwaitingRefresh(true);
    return retryRefresh();
  }
  return {
    awaitingRefresh,
    refreshing,
    refreshError,
    retryRefresh,
    confirm,
    hasConfirmed: () => confirmed.current !== undefined,
  };
}
