'use client';

import {
  useMutation,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query';

// Invalidates when the write settles rather than when it succeeds: a write
// whose response was lost may still have committed, and only a fresh read
// shows which.
//
// A write named by `retainedAs` stays in the mutation cache until the page is
// reloaded, so what became of it outlives the component that made it.
export function useWorkspaceWrite<TInput, TResult>(
  write: (input: TInput) => Promise<TResult>,
  invalidates: readonly QueryKey[],
  retainedAs?: QueryKey,
) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: write,
    ...(retainedAs ? { mutationKey: retainedAs, gcTime: Infinity } : {}),
    onSettled: () =>
      Promise.all(
        invalidates.map((queryKey) => cache.invalidateQueries({ queryKey })),
      ),
  });
}
