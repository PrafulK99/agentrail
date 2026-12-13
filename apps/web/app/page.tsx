import { withSession } from '@edition/auth-adapter';
import { redirect } from 'next/navigation';
import { EntryLayout } from '../components/layout/entry-layout';
import { BootstrapScreen } from '../features/auth/bootstrap-screen';
import { connectReturnPending } from '../features/connect/return.server';
import { authIsConfigured } from '@edition/auth-config.server';
import { entryDestination } from '../lib/auth/entry.server';
import { routes } from '../lib/routes';
export default async function HomePage() {
  const session = authIsConfigured() ? await withSession() : null;
  if (!session?.user) redirect(routes.login);
  const connectPending = await connectReturnPending();
  const destination = await entryDestination(
    session.accessToken,
    connectPending,
  );
  if (destination) redirect(destination);
  return (
    <EntryLayout>
      <BootstrapScreen connectPending={connectPending} />
    </EntryLayout>
  );
}
