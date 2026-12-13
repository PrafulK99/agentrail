import type { QueryObserverResult } from '@tanstack/react-query';
import { ApiError } from './errors';

export function hasBlockingQueryError(
  query: Pick<
    QueryObserverResult<unknown, unknown>,
    'data' | 'isError' | 'error'
  >,
) {
  if (!query.isError) return false;
  if (query.data === undefined) return true;
  const error = query.error;
  if (!(error instanceof ApiError)) return true;
  // Cached content survives temporary read failures, never a lost permission
  // or missing resource. The error remains visible alongside that content.
  return !(
    error.status === 0 ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}
