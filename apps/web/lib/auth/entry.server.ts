import 'server-only';
import type { Api } from '../../api/client';
import { serverApiRequest } from '../../api/server';
import { getCurrentContext, getIdentity } from '../../api/context/requests';
import { ApiError } from '../../api/errors';
import { entryStep } from '../../features/auth/entry-step';
import { routes } from '../routes';

/**
 * Where `/` sends a signed-in person straight from the server, so nothing is
 * drawn: the next step when it is a page, or the product when the session is
 * already in the organization the API chose. It writes no session cookie, so
 * it never refreshes the session.
 *
 * `null` leaves it to the browser step: the session must move into another
 * organization, or the API refused or did not answer, which that step shows
 * in the API's own words.
 */
export async function entryDestination(
  accessToken: string,
  connect: boolean,
): Promise<string | null> {
  const api: Api = (path, schema, options) =>
    serverApiRequest(accessToken, path, schema, options);
  // Asked together: the current organization only matters when the identity
  // says the person belongs to one, and waiting for it after would add a
  // round trip to the common case.
  const [identity, current] = await Promise.allSettled([
    getIdentity(api),
    getCurrentContext(api),
  ]);
  if (identity.status === 'rejected') {
    if (identity.reason instanceof ApiError) return null;
    throw identity.reason;
  }
  const step = entryStep(identity.value, { connect });
  if (step.kind === 'navigate') return step.to;
  // A session in no organization, or in one it can no longer enter, is
  // refused here; the browser step moves it.
  if (current.status === 'rejected') {
    if (current.reason instanceof ApiError) return null;
    throw current.reason;
  }
  return current.value.organization.id === step.orgId
    ? routes.productHome
    : null;
}
