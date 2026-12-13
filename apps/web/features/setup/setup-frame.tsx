'use client';

import type { ReactNode } from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { PageLoading } from '../../components/feedback/page-loading';
import { AccountMenu } from '../../components/layout/account-menu';
import { BrandLogo } from '../../components/layout/sidebar-chrome';
import { ThemeToggle } from '../../components/theme/theme-toggle';
import { contextCopy } from '../context/copy';
import { setupCopy as copy } from './copy';

// The tools screen's own frame. There is no sidebar, and the account menu
// on the right is the way out before Finish Setup.
export function SetupFrame({ children }: { children: ReactNode }) {
  return <FrameLayout account={<AccountMenu />}>{children}</FrameLayout>;
}

export function SetupFrameLoading() {
  return (
    <FrameLayout account={<Skeleton className="size-8 rounded-md" />}>
      <FramePanel>
        <PageLoading label={copy.loading} presentation="summary" />
      </FramePanel>
    </FrameLayout>
  );
}

function FrameLayout({
  account,
  children,
}: {
  account: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-background focus:p-3 focus:text-foreground focus:outline-2 focus:outline-ring"
      >
        {contextCopy.skipNavigation}
      </a>
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 px-6">
        <BrandLogo className="h-6" />
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          {account}
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
      >
        {children}
      </main>
    </div>
  );
}

// Setup's flow fills the frame; anything else (loading, an error) sits in a
// scrolling column of its own.
export function FramePanel({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-4 px-6 py-5">
        {children}
      </div>
    </div>
  );
}
