/**
 * Something this code guarantees did not hold: a row its own query must have
 * returned is missing, or a value its own schema requires is absent. It is
 * always our bug, never the caller's, so it carries no status; the error
 * handler answers it as an internal error and reports it.
 */
export class InvariantViolationError extends Error {
  override readonly name = 'InvariantViolationError';
}
