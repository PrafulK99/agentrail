import type { ReactNode } from 'react';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarProvider,
} from '@agentrail/ui/components/sidebar';
import { PageLoading } from '../feedback/page-loading';
import type { LoadingPresentation } from './route-loading-frame';

export function LoadingShell({
  heading,
  section,
  presentation,
  children,
}: {
  heading: string;
  section?: string;
  presentation: LoadingPresentation;
  children?: ReactNode;
}) {
  return (
    <SidebarProvider
      presentation="rail-panel"
      className="h-dvh min-h-0 overflow-hidden"
    >
      <Sidebar collapsible="icon" aria-hidden="true">
        <SidebarHeader className="h-14 shrink-0 justify-center border-b px-2.5 py-0">
          <Skeleton className="h-7 w-full" />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup className="gap-0.5 px-2.5 py-3">
            <Skeleton className="mb-5 h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="px-2.5 pt-2 pb-2.5">
          <Skeleton className="h-12 w-full group-data-[collapsible=icon]:size-9" />
        </SidebarFooter>
      </Sidebar>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <header className="relative z-10 flex h-14 min-w-0 shrink-0 items-center gap-3 border-b border-[var(--color-border-subtle)] bg-background pr-6 pl-8 text-sm text-muted-foreground">
          {section ? (
            <>
              <span>{section}</span>
              <span aria-hidden="true">/</span>
            </>
          ) : null}
          <span className="font-semibold text-foreground">{heading}</span>
        </header>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-auto px-10 py-8">
          {children ?? <PageLoading presentation={presentation} />}
        </main>
      </div>
    </SidebarProvider>
  );
}
