import type { ReactNode } from 'react';
import { withSession } from '@edition/auth-adapter';
import { redirect } from 'next/navigation';
import { PageLoading } from '../../../components/feedback/page-loading';
import { ContextProvider } from '../../../features/context/provider';
import { authIsConfigured } from '@edition/auth-config.server';
import { routes } from '../../../lib/routes';

// The vendor returns to a fixed path. This page sits outside the product
// frame so the return works before setup has started, then opens the screen
// that began the connection.
export default async function IntegrationCallbackLayout({
  children,
}: {
  children: ReactNode;
}) {
  if (!authIsConfigured() || !(await withSession()).user)
    redirect(routes.login);
  return (
    <ContextProvider loading={<PageLoading presentation="summary" />}>
      {children}
    </ContextProvider>
  );
}
