'use client';
import { useMutationState, type QueryKey } from '@tanstack/react-query';
import { isUnconfirmedWrite } from './errors';

// Operation state belongs to the scoped mutation cache, so remounting a
// dialog cannot authorize a replacement for a pending or uncertain write.
export function useRetainedWriteState(mutationKey: QueryKey) {
  const writes = useMutationState({
    filters: { mutationKey, exact: true },
    select: (mutation) => ({
      status: mutation.state.status,
      error: mutation.state.error,
    }),
  });
  const uncertain = writes.find(
    (write) => write.status === 'error' && isUnconfirmedWrite(write.error),
  );
  return {
    pending: writes.some((write) => write.status === 'pending'),
    error: uncertain?.error,
  };
}
