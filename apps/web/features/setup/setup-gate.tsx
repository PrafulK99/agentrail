'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PagePanel } from '@agentrail/ui/components/page-panel';
import { hasBlockingQueryError } from '../../api/query-state';
import { useSetupProgress } from '../../api/setup/queries';
import { RequestError } from '../../components/feedback/request-error';
import { EntryLayout } from '../../components/layout/entry-layout';
import { RouteLoadingShell } from '../../components/layout/route-loading-shell';
import { setupCopy as copy } from './copy';
import { productGate } from './gate-policy';
import { readFailure } from '../../lib/api-error-message';

// Wraps the product shell. Until Finish Setup starts the flow, nothing
// inside it renders and people are sent to the tools screen. It steers; the
// API still authorizes every read and write.
export function SetupGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const progress = useSetupProgress();
  const decision = productGate(
    !progress.isPending,
    hasBlockingQueryError(progress) ? undefined : progress.data,
  );
  const target = decision.kind === 'redirect' ? decision.to : undefined;
  useEffect(() => {
    if (target) router.replace(target);
  }, [router, target]);
  if (decision.kind === 'show') return children;
  if (decision.kind === 'unavailable')
    return (
      <EntryLayout>
        <PagePanel title={copy.checkFailedTitle}>
          <RequestError
            error={progress.error}
            message={readFailure(progress.error, copy.checkFailed)}
            presentation="blocking"
            retry={() => void progress.refetch()}
          />
        </PagePanel>
      </EntryLayout>
    );
  return <RouteLoadingShell />;
}
