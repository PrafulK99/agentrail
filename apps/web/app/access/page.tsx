import { withSession } from '@edition/auth-adapter';
import { redirect } from 'next/navigation';
import { EntryLayout } from '../../components/layout/entry-layout';
import { AccessScreen } from '../../features/access/screen';
import { connectReturnPending } from '../../features/connect/return.server';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../lib/routes';
export default async function AccessPage() {
  if (!authIsConfigured() || !(await withSession()).user)
    redirect(routes.login);
  return (
    <EntryLayout>
      <AccessScreen connectPending={await connectReturnPending()} />
    </EntryLayout>
  );
}
