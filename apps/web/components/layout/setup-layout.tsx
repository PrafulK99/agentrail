'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@agentrail/ui/lib/utils';
import { contextCopy } from '../../features/context/copy';
import {
  activeSetupDestination,
  setupDestinations,
} from './sidebar-navigation';

// Setup pages share one row of underline tabs, the same way Settings does.
export function SetupLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const active = activeSetupDestination(pathname);
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-1 flex-col">
      <div className="flex h-10 items-stretch border-b border-[var(--color-border-subtle)]">
        <nav
          aria-label={contextCopy.setupNavigation}
          className="grid min-w-0 flex-1 grid-cols-5"
        >
          {setupDestinations.map((tab) => {
            const Icon = tab.icon;
            const current = tab.href === active?.href;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'relative inline-flex h-full items-center justify-center gap-2 text-sm whitespace-nowrap text-[var(--color-text-muted-strong)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
                  'after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-[var(--color-tab-indicator)] after:opacity-0 after:transition-opacity motion-reduce:after:transition-none',
                  current &&
                    'font-medium text-[var(--color-text-primary)] after:opacity-100',
                )}
              >
                <Icon
                  aria-hidden="true"
                  className={cn(
                    'size-3.5 shrink-0',
                    !current && 'text-[var(--color-text-tertiary)]',
                  )}
                />
                {tab.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
