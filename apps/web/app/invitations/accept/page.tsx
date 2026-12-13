import type { Metadata } from 'next';
import Link from 'next/link';
import { routes } from '../../../lib/routes';
import { withSession } from '@edition/auth-adapter';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { Button } from '@agentrail/ui/components/button';
import { EntryLayout } from '../../../components/layout/entry-layout';
import { readInvitation } from '../../../features/invitations/intent.server';
import { invitationCopy as copy } from '../../../features/invitations/copy';
import { authCopy } from '../../../features/auth/copy';
import { authIsConfigured } from '@edition/auth-config.server';
import {
  invitationSignIn,
  invitationSignUp,
} from '../../../features/invitations/actions';
import { AcceptInvitationScreen } from '../../../features/invitations/accept-screen';

export const metadata: Metadata = {
  title: copy.acceptTitle,
  description: copy.authDescription,
  alternates: { canonical: routes.acceptInvitation },
};

export default async function AcceptPage() {
  const token = authIsConfigured() ? await readInvitation() : null;
  if (!token)
    return (
      <EntryLayout>
        <PagePanel
          title={copy.unavailable}
          description={copy.unavailableDescription}
          footer={
            <Button size="sm" asChild variant="secondary">
              <Link href={routes.invitations}>{copy.manage}</Link>
            </Button>
          }
        />
      </EntryLayout>
    );
  const auth = await withSession();
  if (!auth.user)
    return (
      <EntryLayout>
        <PagePanel
          title={copy.acceptTitle}
          description={copy.authDescription}
          footer={
            <>
              <form action={invitationSignUp} className="mr-auto">
                <Button size="sm" variant="secondary">
                  {authCopy.signup.action}
                </Button>
              </form>
              <form action={invitationSignIn}>
                <Button size="sm">{authCopy.login.action}</Button>
              </form>
            </>
          }
        />
      </EntryLayout>
    );
  return (
    <EntryLayout>
      <AcceptInvitationScreen token={token} />
    </EntryLayout>
  );
}
