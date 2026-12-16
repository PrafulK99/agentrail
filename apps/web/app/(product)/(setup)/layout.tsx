import type { ReactNode } from 'react';
import { SetupLayout } from '../../../components/layout/setup-layout';

export default function SetupRouteLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <SetupLayout>{children}</SetupLayout>;
}
