import { ApiError, isUnconfirmedWrite } from '../api/errors';
import { apiCopy } from '../copy/api';
// The API writes what a person reads for every answer it gives, and this app
// writes it for a request that got none (ApiError's message either way).
export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : apiCopy.unavailable;
}
// A create whose outcome is unknown may already exist, and these creates carry
// no idempotency key, so the form that sent it stops offering to save again.
export function isUnconfirmedCreate(creating: boolean, error: unknown) {
  return creating && error != null && isUnconfirmedWrite(error);
}

export function writeErrorMessage(error: unknown, creating = false) {
  if (isUnconfirmedCreate(creating, error)) return apiCopy.unconfirmedCreate;
  if (isUnconfirmedWrite(error)) return apiCopy.unconfirmed;
  return errorMessage(error);
}

// A read the API refused is explained in the API's own words; the screen's
// copy is only for a read that got no answer (SERVICE_RULES.md).
export function readFailure(error: unknown, noAnswer: string) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500
    ? error.message
    : noAnswer;
}
