'use client';

import { PanelLeft } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { Separator } from '@agentrail/ui/components/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
  useSidebar,
} from '@agentrail/ui/components/sidebar';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { useOrganization } from '../../lib/organization-context';
import { organizationCapabilities } from '../../lib/destinations';
import { CommandSearch } from '../../features/command-search/command-search';
import { SignUpAsk } from '../../features/run-access/sign-up-ask';
import { contextCopy } from '../../features/context/copy';
import { GetStartedSection } from './get-started-section';
import { OrganizationSwitcher } from './organization-switcher';
import { useSidebarCounts } from './sidebar-counts';
import { SidebarAccount } from './sidebar-account';
import {
  sidebarNavigation,
  SidebarNavigationLink,
  visibleDestinationGroups,
  type NavigationItem,
} from './sidebar-navigation';

// In Settings no sidebar destination is current; the account row is.
export function AppSidebar({
  activeHref,
  inSettings,
}: {
  activeHref: string | null;
  inSettings: boolean;
}) {
  const { state, toggleSidebar } = useSidebar();
  const organization = useOrganization();
  const counts = useSidebarCounts();
  const groups = visibleDestinationGroups(
    organizationCapabilities(organization, { withAdmin: false }),
  );
  const collapsed = state === 'collapsed';
  const collapseLabel = collapsed
    ? contextCopy.expandSidebar
    : contextCopy.collapseSidebar;
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-14 shrink-0 flex-row items-center gap-0 border-b px-2.5 py-0 group-data-[collapsible=icon]:justify-center">
        <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <OrganizationSwitcher />
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={collapseLabel}
              aria-expanded={!collapsed}
              aria-controls="shell-navigation"
              onClick={toggleSidebar}
            >
              <PanelLeft aria-hidden="true" strokeWidth={1.8} />
            </Button>
          </TooltipTrigger>
          <TooltipContent
            side="right"
            className="hidden min-[1024px]:inline-flex"
          >
            {collapseLabel}
          </TooltipContent>
        </Tooltip>
      </SidebarHeader>
      <SidebarContent className="gap-0 px-2.5 py-3">
        <nav
          id="shell-navigation"
          aria-label={contextCopy.organizationNavigation}
        >
          <SidebarMenu>
            <SidebarMenuItem>
              <CommandSearch />
            </SidebarMenuItem>
          </SidebarMenu>
          {groups.map((group) => (
            <SidebarGroup
              key={group[0]?.href ?? 'group'}
              className="gap-0.5 p-0"
            >
              <NavigationDivider />
              <SidebarMenu className="gap-0.5">
                {group.map((item) => (
                  <SidebarMenuItem key={item.href}>
                    <SidebarNavigationLink
                      item={withCount(item, counts.get(item.href))}
                      activeHref={activeHref}
                    />
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
          <SidebarGroup className="gap-0.5 p-0">
            <NavigationDivider />
            <SidebarMenu className="gap-0.5">
              {/* The sign-up ask points here: the Access page is a Setup tab. */}
              <SignUpAsk>
                <SidebarMenuItem>
                  <SidebarNavigationLink
                    item={sidebarNavigation.setup}
                    activeHref={activeHref}
                  />
                </SidebarMenuItem>
              </SignUpAsk>
            </SidebarMenu>
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter className="min-h-0 shrink gap-2 overflow-hidden px-2.5 pt-2 pb-2.5">
        <GetStartedSection collapsed={collapsed} activeHref={activeHref} />
        <div className="shrink-0">
          <SidebarAccount inSettings={inSettings} />
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}

function withCount(item: NavigationItem, count: number | undefined) {
  return count === undefined ? item : { ...item, count };
}

function NavigationDivider() {
  return (
    <div className="px-2 py-2.5">
      <Separator />
    </div>
  );
}
