'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@agentrail/ui/lib/utils';
import { usePeoplePage } from '../../api/members/queries';
import {
  activeSettingsDestination,
  visibleSettingsTabGroups,
} from '../../components/layout/settings-navigation';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { settingsCopy } from './copy';

// Shared with WorkspaceHeader so TanStack Query reuses one lightweight read.
const ACTIVE_MEMBERS = {
  status: 'active',
  sort: 'name',
  limit: 1,
} as const;

// Settings pages share one row of underline tabs above their content, in four
// groups split by a thin divider.
export function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { role } = useOrganization();
  const people = usePeoplePage(ACTIVE_MEMBERS);
  const memberCount = people.isError ? undefined : people.data?.counts.active;
  const active = activeSettingsDestination(pathname);
  const navRef = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const currentTab = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (currentTab && typeof currentTab.scrollIntoView === 'function') {
      currentTab.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [active?.href]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const update = () => {
      const left = nav.scrollLeft > 2;
      const right = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2;
      setOverflow((current) =>
        current.left === left && current.right === right
          ? current
          : { left, right },
      );
    };
    update();
    nav.addEventListener('scroll', update, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(nav);
    return () => {
      nav.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [role]);

  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-1 flex-col">
      <div className="relative min-w-0">
        {overflow.left ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-background to-transparent"
          />
        ) : null}
        {overflow.right ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-gradient-to-l from-background to-transparent"
          />
        ) : null}
        <nav
          ref={navRef}
          aria-label={settingsCopy.navigation}
          className="flex h-10 min-w-0 items-stretch overflow-x-auto border-b border-[var(--color-border-subtle)]"
        >
          {visibleSettingsTabGroups(role === 'admin').map((group, index) => (
            <Fragment key={group[0]?.href ?? index}>
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  data-slot="settings-tab-divider"
                  className="mx-1 h-4 w-px shrink-0 self-center bg-[var(--color-border-strong)]"
                />
              ) : null}
              {group.map((tab) => {
                const current = tab.href === active?.href;
                const Icon = tab.icon;
                const count =
                  tab.href === routes.members ? memberCount : undefined;
                return (
                  <Link
                    key={tab.href}
                    href={tab.href}
                    aria-current={current ? 'page' : undefined}
                    className={cn(
                      'relative inline-flex h-full shrink-0 items-center gap-1.5 px-3 text-sm whitespace-nowrap text-[var(--color-text-muted-strong)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]',
                      'after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-[var(--color-tab-indicator)] after:opacity-0 after:transition-opacity motion-reduce:after:transition-none',
                      current &&
                        'font-medium text-[var(--color-text-primary)] after:opacity-100',
                    )}
                  >
                    <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{tab.label}</span>
                    {count !== undefined ? (
                      <span
                        data-slot="settings-tab-count"
                        className="font-numeric text-xs text-muted-foreground tabular-nums"
                      >
                        <span className="sr-only">, </span>
                        {count}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </Fragment>
          ))}
        </nav>
      </div>
      <div
        key={active?.href}
        className="flex min-w-0 flex-1 flex-col pt-6 motion-safe:animate-in motion-safe:fade-in-0"
      >
        {children}
      </div>
    </div>
  );
}
