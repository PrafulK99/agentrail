'use client';

import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import type { SdkSetupGithub } from '@agentrail/contracts';
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useConnectLink } from '../../api/integrations/mutations';
import { hasBlockingQueryError } from '../../api/query-state';
import { useSdkSetupGithub } from '../../api/sdk-setup/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { Panel } from '../simulation-analytics/dashboard-chrome';
import { sdkSetupCopy } from './copy';
import { SetupPlan } from './setup-plan';

const copy = sdkSetupCopy.github;

type Connected = Extract<SdkSetupGithub, { state: 'connected' }>;

// What GitHub lets Agentrail do, read live from the installation, and then,
// with a live connection, choosing repositories and the review.
export function GithubAccess() {
  const github = useSdkSetupGithub(true);
  const blocked = hasBlockingQueryError(github);
  return (
    <>
      <Panel title={copy.title}>
        {github.isError ? (
          <RequestError
            error={github.error}
            message={readFailure(github.error, copy.loadFailed)}
            presentation={blocked ? 'inline' : 'refresh'}
            retry={() => void github.refetch()}
          />
        ) : null}
        {blocked ? null : github.data === undefined ? (
          <div role="status" className="flex flex-col gap-2">
            <span className="sr-only">{copy.loading}</span>
            <Skeleton className="h-5 w-80" />
            <Skeleton className="h-5 w-64" />
          </div>
        ) : (
          <GithubState github={github.data} />
        )}
      </Panel>
      {!blocked && github.data?.state === 'connected' ? (
        <SetupPlan github={github.data} />
      ) : null}
    </>
  );
}

function GithubState({ github }: { github: SdkSetupGithub }) {
  switch (github.state) {
    case 'not_connected':
      return <ConnectGithub />;
    case 'removed':
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm">{copy.removed}</p>
          <Button asChild size="sm" variant="secondary">
            <Link href={routes.integrations}>{copy.openIntegrations}</Link>
          </Button>
        </div>
      );
    case 'connected':
      return <Capabilities github={github} />;
  }
}

function ConnectGithub() {
  // The callback brings the Admin back here, not to Integrations.
  const connect = useConnectLink('/journeys/setup');
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm">{copy.notConnected}</p>
      {connect.isError ? (
        <RequestError
          error={connect.error}
          message={writeErrorMessage(connect.error)}
        />
      ) : null}
      <Button
        type="button"
        size="sm"
        disabled={connect.isPending}
        onClick={() =>
          connect.mutate('github', {
            onSuccess: ({ url }) => window.location.assign(url),
          })
        }
      >
        {connect.isPending ? copy.connecting : copy.connect}
      </Button>
    </div>
  );
}

function Capabilities({ github }: { github: Connected }) {
  const { capabilities } = github;
  return (
    <div className="flex flex-col gap-3">
      {github.paused ? (
        <Alert variant="warning" role="status">
          <AlertDescription>{copy.paused}</AlertDescription>
        </Alert>
      ) : null}
      {capabilities.readCode ? null : (
        <Alert variant="warning" role="status">
          <AlertDescription>
            <p>{copy.noReadCode}</p>
            <a href={github.settingsUrl} target="_blank" rel="noreferrer">
              {copy.approveRead}
              <ExternalLink aria-hidden="true" className="ml-1 inline size-3" />
            </a>
          </AlertDescription>
        </Alert>
      )}
      {capabilities.openPullRequests ? (
        <p className="text-sm">{copy.cloud}</p>
      ) : !capabilities.readCode ? null : (
        <Alert role="status">
          <AlertTitle>{copy.readOnlyTitle}</AlertTitle>
          <AlertDescription>
            <p>{copy.readOnly}</p>
            <a href={github.settingsUrl} target="_blank" rel="noreferrer">
              {copy.approve}
              <ExternalLink aria-hidden="true" className="ml-1 inline size-3" />
            </a>
          </AlertDescription>
        </Alert>
      )}
      {capabilities.readDeployments ? null : (
        <p className="text-sm text-muted-foreground">{copy.noDeployments}</p>
      )}
    </div>
  );
}
