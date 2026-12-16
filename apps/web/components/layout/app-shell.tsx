'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@agentrail/ui/lib/utils';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SidebarProvider } from '@agentrail/ui/components/sidebar';
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@agentrail/ui/components/breadcrumb';
import { contextCopy } from '../../features/context/copy';
import { ContextRefreshNotice } from '../../features/context/provider';
import { QuotaGauge } from '../../features/execution-quota/quota-gauge';
import { settingsCopy } from '../../features/settings/copy';
import { routes } from '../../lib/routes';
import { AskCoon } from '../../features/ask-agentrail/ask-coon';
import { ChatProvider, useChat } from '../../features/ask-agentrail/chat-state';
import { AppSidebar } from './app-sidebar';
import { activeSettingsDestination } from './settings-navigation';
import { PageIntro } from './page-intro';
import { SidePanelContext } from './side-panel';
import { TopBarActionsContext } from './top-bar-actions';
import { SystemBanners, useShellBanners } from './system-banners';
import {
  activeSetupDestination,
  activeSidebarDestination,
  sidebarNavigation,
} from './sidebar-navigation';

// The chat sits above the sidebar, so opening Coon can hold the sidebar on
// its rail.
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <ChatProvider>
      <Shell>{children}</Shell>
    </ChatProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const chat = useChat();
  const banners = useShellBanners();
  // Coon's panel is off on Home, so only elsewhere does it take the room.
  const coonOpen = chat.open && pathname !== routes.productHome;
  const settingsDestination = activeSettingsDestination(pathname);
  const setupDestination = activeSetupDestination(pathname);
  const activeDestination =
    settingsDestination ?? activeSidebarDestination(pathname);
  const intro = settingsDestination
    ? { page: settingsCopy.title, intro: contextCopy.intros.settings }
    : activeDestination.intro === undefined
      ? null
      : { page: activeDestination.label, intro: activeDestination.intro };
  const [sidePanel, setSidePanel] = useState<HTMLElement | null>(null);
  const [topBarActions, setTopBarActions] = useState<HTMLElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    main.scrollTop = 0;
    main.scrollLeft = 0;
  }, [pathname]);
  const dockedPanel = <div ref={setSidePanel} className="contents" />;
  const column = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <header className="relative z-10 flex h-14 min-w-0 shrink-0 items-center gap-3 border-b border-[var(--color-border-subtle)] bg-background pr-6 pl-8 text-sm text-muted-foreground">
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="text-sm">
            {settingsDestination ? (
              <>
                <BreadcrumbItem className="shrink-0">
                  <BreadcrumbLink asChild className="text-muted-foreground">
                    <Link href={routes.organization}>{settingsCopy.title}</Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
              </>
            ) : setupDestination ? (
              <>
                <BreadcrumbItem className="shrink-0">
                  <BreadcrumbLink asChild className="text-muted-foreground">
                    <Link href={sidebarNavigation.setup.href}>
                      {contextCopy.setup}
                    </Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
              </>
            ) : null}
            <BreadcrumbItem className="shrink-0">
              <BreadcrumbPage className="font-semibold text-foreground">
                {activeDestination.label}
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        {intro ? <PageIntro page={intro.page} intro={intro.intro} /> : null}
        <div className="ml-auto flex items-center gap-2.5">
          <div ref={setTopBarActions} className="contents" />
          <QuotaGauge />
        </div>
      </header>
      <ContextRefreshNotice className="shrink-0 px-10 pt-4" />
      {/* Relative, so an absolutely positioned descendant (an sr-only
            label, say) is held by this scroller. Otherwise it is placed
            against the document, stretches it past the window, and the page
            scrolls on into blank space after the content ends. Its bottom
            space is Ask Coon's footprint (`bottom-6` plus its `h-16`), so a
            page's last content scrolls clear of the floating raccoon. */}
      <main
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-auto px-10 pt-8 pb-[var(--ask-coon-clearance)] outline-none [scrollbar-gutter:stable]"
      >
        <SidePanelContext value={sidePanel}>
          <TopBarActionsContext value={topBarActions}>
            {children}
          </TopBarActionsContext>
        </SidePanelContext>
      </main>
    </div>
  );
  return (
    <div
      className={cn(
        'flex min-h-0 flex-col',
        banners.length > 0 && 'system-banner-room',
      )}
    >
      {/* First in the tab order, ahead of the notice strip's link. */}
      <Link
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-background focus:p-3 focus:text-foreground focus:outline-2 focus:outline-ring"
      >
        {contextCopy.skipNavigation}
      </Link>
      <SystemBanners banners={banners} />
      <SidebarProvider
        presentation="rail-panel"
        railHeld={coonOpen}
        className="h-dvh min-h-0 overflow-hidden"
      >
        <AppSidebar
          activeHref={
            settingsDestination
              ? null
              : setupDestination
                ? sidebarNavigation.setup.href
                : activeDestination.href
          }
          inSettings={Boolean(settingsDestination)}
        />
        {column}
        {dockedPanel}
        <AskCoon />
      </SidebarProvider>
    </div>
  );
}
