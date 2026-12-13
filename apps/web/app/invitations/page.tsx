import { withSession } from '@edition/auth-adapter';
import { redirect } from 'next/navigation';
import { EntryLayout } from '../../components/layout/entry-layout';
import { ProductFrame } from '../../components/layout/product-frame';
import { PersonalInvitationsScreen } from '../../features/invitations/personal-screen';
import { SettingsLayout } from '../../features/settings/settings-layout';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../lib/routes';
export default async function InvitationsPage() {
  if (!authIsConfigured()) redirect(routes.login);
  const auth = await withSession();
  if (!auth.user) redirect(routes.login);
  // Someone in an organization reads their invitations in the product shell,
  // behind the same Setup gate as every other page. The entry frame is only
  // for someone who belongs to no organization yet.
  if (auth.organizationId)
    return (
      <ProductFrame>
        <SettingsLayout>
          <PersonalInvitationsScreen presentation="page" />
        </SettingsLayout>
      </ProductFrame>
    );
  return (
    <EntryLayout>
      <PersonalInvitationsScreen presentation="panel" />
    </EntryLayout>
  );
}
