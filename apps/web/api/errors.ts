/**
 * An answer the API refused, or a request that got no usable answer. The
 * message is what a person reads: the API's own sentence when it answered,
 * else this app's copy for what went wrong on the way.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// A write whose response was lost, timed out, or failed on the server may
// still have committed. Its outcome is unknown, not failed, and repeating it
// could apply it twice.
export function isUnconfirmedWrite(error: unknown) {
  return (
    !(error instanceof ApiError) ||
    error.status === 0 ||
    error.status === 408 ||
    error.status >= 500
  );
}
