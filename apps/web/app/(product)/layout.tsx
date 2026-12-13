import type { ReactNode } from 'react';
import { withSession } from '@edition/auth-adapter';
import { redirect } from 'next/navigation';
import { routes } from '../../lib/routes';
import { authIsConfigured } from '@edition/auth-config.server';
import { ProductFrame } from '../../components/layout/product-frame';
export default async function ProductLayout({
  children,
}: {
  children: ReactNode;
}) {
  if (!authIsConfigured() || !(await withSession()).user)
    redirect(routes.login);
  return <ProductFrame>{children}</ProductFrame>;
}
