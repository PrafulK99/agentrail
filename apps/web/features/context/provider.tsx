'use client';
import type { ReactNode } from 'react';
import { OrganizationContext } from '../../lib/organization-context';
import { Button } from '@agentrail/ui/components/button';
import Link from 'next/link';
import { hasBlockingQueryError } from '../../api/query-state';
import { useCurrentContext } from '../../api/context/queries';
import { contextCopy } from './copy';
import { RouteLoadingShell } from '../../components/layout/route-loading-shell';
import { RequestError } from '../../components/feedback/request-error';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { EntryLayout } from '../../components/layout/entry-layout';
import { routes } from '../../lib/routes';
import { readFailure } from '../../lib/api-error-message';

// `loading` replaces the product shell skeleton for a frame that has no
// sidebar, such as Setup. `refreshNotice` is `page` when the product shell
// places the notice in the content column. A notice above that shell sits
// under the fixed sidebar, so the message is cut off and only the page
// header moves down.
export function ContextProvider({
  children,
  loading = <RouteLoadingShell />,
  refreshNotice = 'frame',
}: {
  children: ReactNode;
  loading?: ReactNode;
  refreshNotice?: 'frame' | 'page';
}) {
  const query = useCurrentContext();
  if (query.isPending) return loading;
  if (hasBlockingQueryError(query) || !query.data)
    return (
      <EntryLayout>
        <PagePanel title={contextCopy.contextUnavailable}>
          <RequestError
            error={query.error}
            presentation="blocking"
            retry={() => void query.refetch()}
            retryLabel={contextCopy.retryContext}
          />
          <Button asChild variant="secondary" size="sm">
            <Link href={routes.home}>{contextCopy.resolve}</Link>
          </Button>
        </PagePanel>
      </EntryLayout>
    );
  return (
    <OrganizationContext value={query.data}>
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
        {refreshNotice === 'frame' && query.isError ? (
          <div className="shrink-0 px-5 xl:px-6">
            <ContextRefreshNotice />
          </div>
        ) : null}
        <div className="min-h-0 flex-1 [&>div]:h-full">{children}</div>
      </div>
    </OrganizationContext>
  );
}

export function ContextRefreshNotice({ className }: { className?: string }) {
  const query = useCurrentContext();
  if (!query.isError || query.data === undefined) return null;
  if (hasBlockingQueryError(query)) return null;
  return (
    <div className={className}>
      <RequestError
        error={query.error}
        presentation="refresh"
        message={readFailure(query.error, contextCopy.contextRefreshFailed)}
        retry={() => void query.refetch()}
        retryLabel={contextCopy.retryContext}
      />
    </div>
  );
}
