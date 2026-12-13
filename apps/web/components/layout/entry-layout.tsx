import type { ReactNode } from 'react';
import Link from 'next/link';
import { contextCopy } from '../../features/context/copy';
import { routes } from '../../lib/routes';
import { ThemeToggle } from '../theme/theme-toggle';
import { BrandLogo } from './sidebar-chrome';

export function EntryLayout({
  children,
  account,
  presentation = 'centered',
}: {
  children: ReactNode;
  account?: ReactNode;
  presentation?: 'centered' | 'fill';
}) {
  if (presentation === 'fill') {
    return (
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-background focus:p-3 focus:text-foreground focus:outline-2 focus:outline-ring"
        >
          {contextCopy.skipNavigation}
        </a>
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 px-6">
          <Link
            href={routes.home}
            className="flex items-center gap-2 rounded-md text-lg font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BrandLogo className="h-6" />
          </Link>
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

  return (
    <div className="flex min-h-dvh flex-col bg-background p-10">
      <header className="flex items-center justify-between gap-4">
        <Link
          href={routes.home}
          className="flex items-center gap-2 rounded-md text-lg font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <BrandLogo />
        </Link>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          {account}
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center py-12">
        {children}
      </main>
    </div>
  );
}
