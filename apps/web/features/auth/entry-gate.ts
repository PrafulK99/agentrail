import { redirect } from 'next/navigation';
import { withSession } from '@edition/auth-adapter';
import { readInvitation } from '../invitations/intent.server';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../lib/routes';

/** Signed-in visitors leave the form. An invitation cookie sets where sign-in returns. */
export async function authEntry() {
  const configured = authIsConfigured();
  if (!configured) return { configured, returnTo: routes.home };
  const invited = await readInvitation();
  if ((await withSession()).user)
    redirect(invited ? routes.acceptInvitation : routes.home);
  return {
    configured,
    returnTo: invited ? routes.acceptInvitation : routes.home,
  };
}
