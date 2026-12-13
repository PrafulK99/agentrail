import type { Metadata } from 'next';
import { withSession } from '@edition/auth-adapter';
import { Button } from '@agentrail/ui/components/button';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { EntryLayout } from '../../components/layout/entry-layout';
import { authCopy } from '../../features/auth/copy';
import { connectSignIn, connectSignUp } from '../../features/connect/actions';
import { connectCopy as copy } from '../../features/connect/copy';
import { connectRequestIdSchema } from '../../features/connect/return.server';
import { ConnectScreen } from '../../features/connect/screen';
import { authIsConfigured } from '@edition/auth-config.server';

export const metadata: Metadata = {
  title: copy.pageTitle,
  robots: { index: false },
};

/**
 * The sign-in server sends a browser here with the pending sign-in's id
 * (`/connect?request=…`). Someone signed out signs in or signs up first, and
 * comes back through `/connect/resume`.
 */
export default async function ConnectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const request = connectRequestIdSchema.safeParse(
    (await searchParams).request,
  );
  if (!request.success || !authIsConfigured())
    return (
      <EntryLayout>
        <PagePanel
          title={copy.incompleteTitle}
          description={copy.incompleteDescription}
        />
      </EntryLayout>
    );
  if (!(await withSession()).user)
    return (
      <EntryLayout>
        <PagePanel
          title={copy.pageTitle}
          description={copy.signInDescription}
          footer={
            <>
              <form
                action={connectSignUp.bind(null, request.data)}
                className="mr-auto"
              >
                <Button size="sm" variant="secondary">
                  {authCopy.signup.action}
                </Button>
              </form>
              <form action={connectSignIn.bind(null, request.data)}>
                <Button size="sm">{authCopy.login.action}</Button>
              </form>
            </>
          }
        />
      </EntryLayout>
    );
  return (
    <EntryLayout>
      <ConnectScreen uid={request.data} />
    </EntryLayout>
  );
}
