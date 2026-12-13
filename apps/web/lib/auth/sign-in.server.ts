import 'server-only';

import { readConnectReturn } from '../../features/connect/return.server';
import { readInvitation } from '../../features/invitations/intent.server';
import { routes } from '../routes';

/**
 * The destination comes from a sealed intent or a fixed internal path.
 */
export async function signInDestination(requested: unknown) {
  if (await readInvitation()) return routes.acceptInvitation;
  if (await readConnectReturn()) return routes.resumeConnect;
  return requested === routes.acceptInvitation
    ? routes.acceptInvitation
    : routes.home;
}
