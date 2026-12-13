'use client';

import { useState, type ComponentProps, type ReactNode } from 'react';
import { WebAuthProvider } from '@agentrail/web-auth';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider, useTheme } from 'next-themes';

import { ApiUrlContext } from '../features/journeys/api-url';
import { DesktopViewport } from '../components/layout/desktop-viewport';
import { loadSession } from '../lib/auth/actions';
import { commandCopy } from '../copy/command';
import { PageLoading } from '../components/feedback/page-loading';
import { PostHogIdentity } from '../lib/analytics/identity';
import { SessionBoundary } from '../lib/auth/session-boundary';
import { Toaster } from '@agentrail/ui/components/sonner';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';

function ThemeToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster theme={resolvedTheme === 'dark' ? 'dark' : 'light'} />;
}

export function Providers({
  children,
  initialAuth,
  apiUrl,
}: {
  children: ReactNode;
  apiUrl: string;
  initialAuth: NonNullable<
    ComponentProps<typeof WebAuthProvider>['initialAuth']
  >;
}) {
  return (
    <WebAuthProvider
      key={initialAuth.user?.id ?? 'signed-out'}
      initialAuth={initialAuth}
      loadSession={loadSession}
    >
      <AppProviders apiUrl={apiUrl}>{children}</AppProviders>
    </WebAuthProvider>
  );
}

export function AppProviders({
  children,
  apiUrl,
}: {
  children: ReactNode;
  apiUrl: string;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <ApiUrlContext.Provider value={apiUrl}>
      <PostHogIdentity />
      <QueryClientProvider client={queryClient}>
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem>
          <TooltipProvider>
            <SessionBoundary
              fallback={
                <DesktopViewport>
                  <PageLoading label={commandCopy.processing} />
                </DesktopViewport>
              }
            >
              {children}
              <div className="desktop-content">
                <ThemeToaster />
              </div>
            </SessionBoundary>
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ApiUrlContext.Provider>
  );
}
