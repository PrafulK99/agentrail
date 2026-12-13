'use client';

import type { IntegrationProvider } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Spinner } from '@agentrail/ui/components/spinner';
import { hasBlockingQueryError } from '../../api/query-state';
import { useSetupProgress } from '../../api/setup/queries';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { integrationsCopy as copy } from './copy';
import { useConnectionCallback } from './use-connection-callback';

// Shown while the API finishes the connect, until the page it returns to
// replaces it. Once the code is posted it says so in words: GitHub's checks
// can take many seconds, and a page of grey bars invites a refresh, which
// finds the code already gone. An unreadable setup step stays here, with the
// vendor's query intact.
export function IntegrationCallbackScreen({
  provider,
}: {
  provider: IntegrationProvider;
}) {
  const progress = useSetupProgress();
  const { posted } = useConnectionCallback(provider);
  if (hasBlockingQueryError(progress)) {
    return (
      <div className="flex flex-1 items-center justify-center p-10">
        <RequestError
          error={progress.error}
          retry={() => void progress.refetch()}
        />
      </div>
    );
  }
  if (posted) {
    return (
      <div className="flex flex-1 items-center justify-center p-10">
        <Alert variant="info" role="status" className="max-w-md">
          <Spinner />
          <AlertDescription>
            {copy.finishing(copy.vendors[provider])}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  return (
    <PageLoading
      label={copy.finishing(copy.vendors[provider])}
      presentation="summary"
    />
  );
}
