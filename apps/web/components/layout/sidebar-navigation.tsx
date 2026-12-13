'use client';

import Link from 'next/link';
import { SidebarMenuButton } from '@agentrail/ui/components/sidebar';
import { CountBadge } from '@agentrail/ui/components/count-badge';
import { DotBadge } from '@agentrail/ui/components/dot-badge';
import { cn } from '@agentrail/ui/lib/utils';
import { routes } from '../../lib/routes';
import {
  allowedDestination,
  navigationItem,
  SIDEBAR_PLACEMENTS,
  sidebarNavigation,
  type EditionCapabilities,
  type NavigationItem,
} from '../../lib/destinations';
import { destinations } from '@edition/destinations';

export { sidebarNavigation };
export type { NavigationItem };

function placed(
  placement: (typeof SIDEBAR_PLACEMENTS)[number] | 'hidden',
  capabilities: EditionCapabilities,
): NavigationItem[] {
  return destinations
    .filter(
      (item) =>
        item.placement === placement && allowedDestination(item, capabilities),
    )
    .map(navigationItem);
}

// Above the Setup group, each list sits below its own divider. An edition's
// row shows only when the organization has the capability it names.
export function visibleDestinationGroups(
  capabilities: EditionCapabilities,
): readonly (readonly NavigationItem[])[] {
  return SIDEBAR_PLACEMENTS.map((placement) => placed(placement, capabilities));
}

// The tabs across Setup, in order. Brand Vault is the page the sidebar opens.
export const setupDestinations = [
  sidebarNavigation.brandVault,
  sidebarNavigation.topics,
  sidebarNavigation.tags,
  sidebarNavigation.repositories,
  sidebarNavigation.runAccess,
] as const;

export function activeSetupDestination(pathname: string) {
  return setupDestinations.find(
    (item) => pathname === item.href || pathname.startsWith(`${item.href}/`),
  );
}

// Pages outside the sidebar, such as Settings, fall back to Home. Hidden
// pages, such as PR checks, still name themselves.
export function activeSidebarDestination(pathname: string): NavigationItem {
  if (pathname.startsWith(routes.workflowAttempt('')))
    return sidebarNavigation.workflows;
  const destination = [
    ...visibleDestinationGroups('all').flat(),
    ...placed('hidden', 'all'),
    ...setupDestinations,
    sidebarNavigation.getStarted,
  ].find((item) => pathname.startsWith(item.href));
  return destination ?? sidebarNavigation.home;
}

export function SidebarNavigationLink({
  item,
  activeHref,
  className,
}: {
  item: NavigationItem;
  activeHref: string | null;
  className?: string | undefined;
}) {
  const isActive = activeHref === item.href;
  const count = item.count ?? 0;
  return (
    <SidebarMenuButton
      asChild
      isActive={isActive}
      className={cn('group/navigation relative', className)}
      tooltip={{
        children: item.label,
        className: 'hidden min-[1024px]:inline-flex',
      }}
    >
      <Link
        href={item.href}
        aria-label={item.label}
        aria-current={isActive ? 'page' : undefined}
      >
        <item.icon aria-hidden="true" />
        <span className="group-data-[collapsible=icon]:hidden">
          {item.label}
        </span>
        {count > 0 ? (
          <>
            <CountBadge
              variant={isActive ? 'active' : 'default'}
              className="ml-auto group-data-[collapsible=icon]:hidden"
            >
              {count}
            </CountBadge>
            {/* On the 60px rail the count gives way to a dot on the icon. */}
            <DotBadge
              tone="accent"
              data-slot="navigation-dot"
              className="absolute top-1.5 right-1.5 hidden group-data-[collapsible=icon]:inline-flex"
            />
          </>
        ) : null}
      </Link>
    </SidebarMenuButton>
  );
}
