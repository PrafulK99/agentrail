'use client';

import { PageSample } from '../tour/page-sample';
import { useState } from 'react';
import Link from 'next/link';
import { Radar, RotateCcw, Settings, TriangleAlert } from 'lucide-react';
import type { AgentReadinessScanView } from '@agentrail/contracts';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { Spinner } from '@agentrail/ui/components/spinner';
import { StatusPill } from '@agentrail/ui/components/status-pill';
import { toast } from '@agentrail/ui/components/sonner';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { ApiError, isUnconfirmedWrite } from '../../api/errors';
import { useScanNowMutation } from '../../api/agent-readiness/mutations';
import {
  useRecentReadinessScans,
  useReadinessSettings,
} from '../../api/agent-readiness/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { ShellTopBarActions } from '../../components/layout/top-bar-actions';
import { ReauthenticateButton } from '../auth/reauthenticate-button';
import { durationOf } from '../executions/format';
import { apiCopy } from '../../copy/api';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { readinessCopy as copy } from './copy';
import { activeScan, addressHost, latestFinished } from './format';
import { ScanHistory } from './scan-history';
import { ScoreBand } from './score-card';

export function AgentReadinessScreen() {
  const real = useRecentReadinessScans();
  return (
    <PageSample
      pending={real.isPending}
      empty={real.isSuccess && real.data.total === 0}
    >
      <AgentReadinessScreenContent />
    </PageSample>
  );
}

function AgentReadinessScreenContent() {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4"
    >
      <ReadinessOverview />
    </div>
  );
}

function ReadinessOverview() {
  const settings = useReadinessSettings();
  const recent = useRecentReadinessScans();
  const blocked = hasBlockingQueryError(recent);
  const scans = blocked ? [] : (recent.data?.items ?? []);
  const off = settings.data?.enabled === false;
  const site = settings.data
    ? addressHost(settings.data.websiteUrl)
    : copy.yourSite;

  if (recent.isPending) return <ReadinessLoading />;
  if (blocked) {
    return (
      <ReadinessPageError
        error={recent.error}
        retry={() => void recent.refetch()}
      />
    );
  }
  if (recent.isSuccess && recent.data.total === 0) {
    return (
      <>
        <OverviewActions off={off} running={false} scan={false} />
        {off ? <ReadinessOff /> : null}
        <ReadinessEmpty site={site} off={off} />
      </>
    );
  }

  return (
    <ReadinessLoaded
      scans={scans}
      readAt={recent.dataUpdatedAt}
      off={off}
      settingsError={settings.isError ? settings.error : undefined}
      pagesError={recent.isError ? recent.error : undefined}
      refetchSettings={() => {
        void settings.refetch();
      }}
      refetchPages={() => {
        void recent.refetch();
      }}
    />
  );
}

// `scans` are the newest, which hold the latest score, the one it moved from
// and any scan in progress; the history reads its own pages.
function ReadinessLoaded({
  scans,
  readAt,
  off,
  settingsError,
  pagesError,
  refetchSettings,
  refetchPages,
}: {
  scans: readonly AgentReadinessScanView[];
  readAt: number;
  off: boolean;
  settingsError: unknown;
  pagesError: unknown;
  refetchSettings: () => void;
  refetchPages: () => void;
}) {
  const running = activeScan(scans);
  const finished = latestFinished(scans);
  const failedSince = failedAfter(scans, finished, running !== undefined);
  return (
    <>
      <OverviewActions off={off} running={running !== undefined} />
      {settingsError !== undefined ? (
        <RequestError
          error={settingsError}
          message={readFailure(settingsError, copy.refreshFailed)}
          presentation="refresh"
          retry={refetchSettings}
        />
      ) : null}
      {pagesError !== undefined ? (
        <RequestError
          error={pagesError}
          message={readFailure(pagesError, copy.refreshFailed)}
          presentation="refresh"
          retry={refetchPages}
        />
      ) : null}
      {off ? <ReadinessOff /> : null}
      <ScanStatus scans={scans} running={running} />
      {failedSince?.endingCause && finished?.score != null ? (
        <FailedScan
          cause={failedSince.endingCause}
          score={finished.score}
          off={off}
          running={Boolean(running)}
        />
      ) : null}
      <ScoreBand scans={scans} readAt={readAt} />
      <ScanHistory recent={scans} />
    </>
  );
}

function failedAfter(
  scans: readonly AgentReadinessScanView[],
  finished: AgentReadinessScanView | undefined,
  running: boolean,
) {
  if (running) return undefined;
  const newest = scans.find((scan) => scan.state === 'ended');
  if (
    !newest ||
    newest === finished ||
    newest.ending === null ||
    newest.ending === 'finished' ||
    newest.endingCause === null
  ) {
    return undefined;
  }
  return newest;
}

// The page's actions in the top bar: its settings, which a Member reads, and
// Scan now.
function OverviewActions({
  off,
  running,
  scan = true,
}: {
  off: boolean;
  running: boolean;
  // The never-scanned card holds Scan now itself.
  scan?: boolean;
}) {
  return (
    <ShellTopBarActions>
      <Button asChild size="sm" variant="secondary">
        <Link href={routes.agentReadinessSettings}>
          <Settings aria-hidden="true" />
          {copy.settings}
        </Link>
      </Button>
      {scan ? <ScanNowButton off={off} running={running} /> : null}
    </ShellTopBarActions>
  );
}

function scanHost(scan: AgentReadinessScanView) {
  const [first] = scan.surfaces;
  return first ? addressHost(first.url) : undefined;
}

// While a scan runs, the host it reads; once a scan seen running finishes,
// how long it took. Nothing otherwise.
function ScanStatus({
  scans,
  running,
}: {
  scans: readonly AgentReadinessScanView[];
  running: AgentReadinessScanView | undefined;
}) {
  const [seen, setSeen] = useState<string>();
  if (running && running.id !== seen) setSeen(running.id);
  if (running) {
    const host = scanHost(running);
    return (
      <StatusPill tone="neutral" className="self-start">
        <span role="status">
          {host ? copy.scanRunning(host) : copy.scanRunningPlain}
        </span>
      </StatusPill>
    );
  }
  const ended = scans.find((scan) => scan.id === seen);
  if (
    !ended ||
    ended.ending !== 'finished' ||
    !ended.claimedAt ||
    !ended.endedAt
  ) {
    return null;
  }
  const host = scanHost(ended);
  const took = durationOf(ended.claimedAt, ended.endedAt);
  return (
    <StatusPill tone="success" className="self-start">
      <span role="status">
        {host ? copy.scanEnded(host, took) : copy.scanEndedPlain(took)}
      </span>
    </StatusPill>
  );
}

function ScanNowButton({ off, running }: { off: boolean; running: boolean }) {
  const scanNow = useScanNowMutation();
  function start() {
    scanNow.mutate(undefined, {
      onSuccess: () => toast.success(copy.scanShown),
      onError: (error) =>
        toast.error(
          isUnconfirmedWrite(error)
            ? copy.scanUnconfirmed
            : writeErrorMessage(error),
        ),
    });
  }
  const pending = scanNow.isPending;
  const button = (
    <Button
      type="button"
      size="sm"
      disabled={off || pending || running}
      onClick={start}
    >
      {pending || running ? (
        <Spinner tone="current" />
      ) : (
        <Radar aria-hidden="true" />
      )}
      {pending ? copy.starting : running ? copy.scanning : copy.scanNow}
    </Button>
  );
  if (!off) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0}>{button}</span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{copy.scanNowOff}</TooltipContent>
    </Tooltip>
  );
}

function FailedScan({
  cause,
  score,
  off,
  running,
}: {
  cause: string;
  score: number;
  off: boolean;
  running: boolean;
}) {
  return (
    <Alert variant="error" className="items-center">
      <TriangleAlert aria-hidden="true" />
      <AlertDescription className="flex-row items-center justify-between gap-3">
        <span>{copy.scanFailedAlert(cause, score)}</span>
        <ScanAgain off={off} running={running} />
      </AlertDescription>
    </Alert>
  );
}

function ScanAgain({ off, running }: { off: boolean; running: boolean }) {
  const scanNow = useScanNowMutation();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="shrink-0"
      disabled={off || running || scanNow.isPending}
      onClick={() =>
        scanNow.mutate(undefined, {
          onSuccess: () => toast.success(copy.scanShown),
          onError: (error) =>
            toast.error(
              isUnconfirmedWrite(error)
                ? copy.scanUnconfirmed
                : writeErrorMessage(error),
            ),
        })
      }
    >
      <RotateCcw aria-hidden="true" />
      {copy.scanAgain}
    </Button>
  );
}

function ReadinessOff() {
  const { role } = useOrganization();
  return (
    <Alert>
      <AlertDescription>
        <p className="font-medium">{copy.readinessOff}</p>
        {role === 'admin' ? (
          <Link
            href={routes.agentReadinessSettings}
            className="w-fit underline underline-offset-4"
          >
            {copy.readinessOffAdmin}
          </Link>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function ReadinessLoading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">{copy.loading}</span>
      <Skeleton className="h-[236px] w-full" />
      <div className="grid grid-cols-2 gap-4">
        <Skeleton className="h-[248px] w-full" />
        <Skeleton className="h-[248px] w-full" />
      </div>
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}

function ReadinessPageError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const signedOut = error instanceof ApiError && error.status === 401;
  return (
    <EmptyState
      role="alert"
      className="mx-auto min-h-[362px] max-w-[600px] py-16"
      illustration={<RaccoonIllustration />}
      title={copy.unavailableTitle}
      description={
        signedOut
          ? readFailure(error, copy.unavailableDetail)
          : error instanceof ApiError
            ? error.message
            : copy.unavailableDetail
      }
      action={
        signedOut ? (
          <ReauthenticateButton />
        ) : (
          <Button type="button" variant="secondary" onClick={retry}>
            <RotateCcw aria-hidden="true" />
            {apiCopy.retry}
          </Button>
        )
      }
    />
  );
}

function ReadinessEmpty({ site, off }: { site: string; off: boolean }) {
  return (
    <EmptyState
      className="min-h-[362px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.noScans}
      description={copy.noScansDescription(site)}
      action={<ScanNowButton off={off} running={false} />}
    />
  );
}
