import {
  redirectMoved,
  type PageSearchParams,
} from '../../../../lib/moved-route';
import { routes } from '../../../../lib/routes';

// The organization's invitations are the Invited rows in Members.
export default async function OrganizationInvitationsRedirect({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  return redirectMoved(routes.members, searchParams, { status: 'pending' });
}
