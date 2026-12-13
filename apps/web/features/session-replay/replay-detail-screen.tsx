'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, ChevronLeft, Share, X } from 'lucide-react';
import {
  productTourSampleIdPrefix,
  SIMULATION_ATTEMPT_MAX,
  type SimulationRunHeader,
  type SimulationRunStatus,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Input } from '@agentrail/ui/components/input';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { toast } from '@agentrail/ui/components/sonner';
import { ApiError } from '../../api/errors';
import { hasBlockingQueryError } from '../../api/query-state';
import {
  useRunAttempts,
  useRunHeader,
  useRunJourney,
} from '../../api/simulations/queries';
import { PageLoading } from '../../components/feedback/page-loading';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { routes } from '../../lib/routes';
import { useLocationSearch } from '../../lib/url-state';
import { useChatPageRecord } from '../ask-agentrail/page-record';
import { journeyCopy } from '../executions/copy';
import type { Attempt } from '../executions/execution-summary';
import { agentLabel, timeAgo } from '../executions/format';
import { browserPart } from '../executions/journey-browser';
import { journeyReport } from '../executions/journey-report';
import { clock, type Journey } from '../executions/journey-view';
import { replayActivity } from '../executions/player-model';
import { SessionPlayer } from '../executions/session-player';
import { STATUS_OF_ENDING, StatusBadge } from '../executions/status-badge';
import { useReplay } from '../executions/use-replay';
import { AgentLogo } from '../simulations/agent-logo';
import { PageSample } from '../tour/page-sample';
import { TourPending } from '../tour/tour-pending';
import { sessionReplayCopy as copy } from './copy';

export function ReplayDetailScreen({ runId }: { runId: string }) {
  const router = useRouter();
  const sampleRecord = runId.startsWith(productTourSampleIdPrefix);
  return (
    <PageSample
      pending={false}
      empty={sampleRecord}
      sampleRecord={sampleRecord}
      exitHref={sampleRecord ? routes.sessionReplay : undefined}
      onExit={() => router.replace(routes.sessionReplay)}
    >
      <ReplayDetailContent runId={runId} />
    </PageSample>
  );
}

function ReplayDetailContent({ runId }: { runId: string }) {
  const { organization, workspace } = useOrganization();
  return (
    <div
      key={`${organization.id}:${workspace.id}`}
      className="flex w-full min-w-0 flex-1 flex-col gap-4"
    >
      <Link
        href={routes.sessionReplay}
        className="inline-flex items-center gap-1 self-start text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" className="size-3.5" />
        {copy.allRecordings}
      </Link>
      <StoredReplay runId={runId} />
    </div>
  );
}

function parseAttempt(params: URLSearchParams): number | undefined {
  const raw = params.get('attempt');
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) &&
    value >= 1 &&
    value <= SIMULATION_ATTEMPT_MAX
    ? value
    : undefined;
}

function isMissingResource(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 400 || error.status === 404)
  );
}

function statusOf(
  header: SimulationRunHeader,
  attempt: Attempt | undefined,
  isCurrentAttempt: boolean,
): SimulationRunStatus | null {
  if (attempt !== undefined) {
    return attempt.ending !== null
      ? STATUS_OF_ENDING[attempt.ending]
      : 'running';
  }
  if (!isCurrentAttempt) return null;
  if (header.execution.ending !== null)
    return STATUS_OF_ENDING[header.execution.ending];
  return header.execution.attempt === null ? 'waiting' : 'running';
}

function startedAtOf(
  header: SimulationRunHeader,
  attempt: Attempt | undefined,
  isCurrentAttempt: boolean,
): string | null {
  if (attempt?.startedAt) return attempt.startedAt;
  if (!isCurrentAttempt) return null;
  return header.execution.startedAt ?? header.createdAt;
}

function durationSecondsOf(
  attempt: Attempt | undefined,
  journey: Journey | undefined,
): number | null {
  if (attempt?.startedAt && attempt.endedAt) {
    const ms = Date.parse(attempt.endedAt) - Date.parse(attempt.startedAt);
    if (Number.isFinite(ms) && ms >= 0) return ms / 1000;
  }
  return journey ? journey.seconds : null;
}

function StoredReplay({ runId }: { runId: string }) {
  const params = useLocationSearch();
  const requestedAttempt = useMemo(() => parseAttempt(params), [params]);
  const header = useRunHeader(runId);
  useChatPageRecord(
    header.data
      ? {
          kind: 'run',
          id: header.data.runId,
          name: `${header.data.agent} · ${header.data.model}`,
        }
      : null,
  );
  if (header.isPending)
    return (
      <TourPending>
        <PageLoading label={copy.loadingRecording} presentation="summary" />
      </TourPending>
    );
  if (hasBlockingQueryError(header) || !header.data) {
    const missing = isMissingResource(header.error);
    return (
      <div className="flex flex-1 flex-col justify-center">
        <RequestError
          error={header.error}
          message={readFailure(header.error, copy.recordingUnavailable)}
          presentation="blocking"
          {...(missing ? {} : { retry: () => void header.refetch() })}
        />
      </div>
    );
  }
  return (
    <ReplayPage
      header={header.data}
      requestedAttempt={requestedAttempt}
      refreshError={header.isError ? header.error : undefined}
      retry={() => void header.refetch()}
    />
  );
}

function ReplayPage({
  header,
  requestedAttempt,
  refreshError,
  retry,
}: {
  header: SimulationRunHeader;
  requestedAttempt: number | undefined;
  refreshError: unknown;
  retry: () => void;
}) {
  const [now] = useState(() => Date.now());
  const [shareFallbackUrl, setShareFallbackUrl] = useState<string | null>(null);
  const going = header.execution.state !== 'ended';
  const attempts = useRunAttempts(header.runId, going);
  const shown = requestedAttempt ?? header.execution.attempt ?? undefined;
  const isCurrentAttempt =
    requestedAttempt === undefined ||
    requestedAttempt === header.execution.attempt;
  const selected = attempts.data?.find((one) => one.attempt === shown);
  const journeyQuery = useRunJourney(header.runId, shown, true);
  const loadedJourney =
    journeyQuery.data && !('unavailable' in journeyQuery.data)
      ? journeyQuery.data
      : undefined;
  const promptTitle =
    header.promptText.trim().split(/\r?\n/u)[0] ?? header.promptText;
  const status = statusOf(header, selected, isCurrentAttempt);
  const startedAt = startedAtOf(header, selected, isCurrentAttempt);
  const durationSeconds = durationSecondsOf(selected, loadedJourney);
  const journeyHref = routes.executionJourney(header.runId, requestedAttempt);

  const share = () => {
    const url = window.location.href;
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      setShareFallbackUrl(url);
      toast.error(copy.shareCopyFailed);
      return;
    }
    void clipboard.writeText(url).then(
      () => {
        setShareFallbackUrl(null);
        toast.success(copy.shareCopied);
      },
      () => {
        setShareFallbackUrl(url);
        toast.error(copy.shareCopyFailed);
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      {refreshError === undefined ? null : (
        <RequestError
          error={refreshError}
          message={readFailure(refreshError, copy.recordingUnavailable)}
          presentation="refresh"
          retry={retry}
        />
      )}
      {!isCurrentAttempt && attempts.isError ? (
        <RequestError
          error={attempts.error}
          message={readFailure(attempts.error, copy.attemptsUnavailable)}
          presentation="refresh"
          retry={() => void attempts.refetch()}
        />
      ) : null}
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-[var(--color-border-button)] bg-card">
            <AgentLogo
              agent={header.agent}
              provider={header.provider}
              className="size-5"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
              <h1 className="text-base leading-6 font-semibold break-words text-foreground">
                {promptTitle}
              </h1>
              {status === null ? null : <StatusBadge status={status} />}
            </div>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs leading-5 text-muted-foreground">
              <span>{agentLabel(header.agent)}</span>
              <MetaSeparator />
              <span className="truncate font-mono">{header.model}</span>
              {startedAt === null ? null : (
                <>
                  <MetaSeparator />
                  <time dateTime={startedAt}>{timeAgo(startedAt, now)}</time>
                </>
              )}
              {durationSeconds === null ? null : (
                <>
                  <MetaSeparator />
                  <span className="font-mono tabular-nums">
                    {clock(durationSeconds)}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 self-center">
          <Button
            type="button"
            variant="outline"
            size="compact"
            onClick={share}
          >
            <Share aria-hidden="true" />
            {copy.share}
          </Button>
          <Button asChild variant="outline" size="compact">
            <Link href={journeyHref}>
              <ArrowUpRight aria-hidden="true" />
              {copy.openJourney}
            </Link>
          </Button>
        </div>
      </div>
      {shareFallbackUrl === null ? null : (
        <div
          role="region"
          aria-label={copy.shareFallbackLabel}
          className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2"
        >
          <Input
            type="text"
            readOnly
            value={shareFallbackUrl}
            aria-label={copy.shareUrlLabel}
            className="h-8 min-w-0 flex-1 font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={copy.dismissShare}
            onClick={() => setShareFallbackUrl(null)}
          >
            <X aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      )}
      <ReplayBody runId={header.runId} journey={journeyQuery} />
    </div>
  );
}

function ReplayBody({
  runId,
  journey,
}: {
  runId: string;
  journey: ReturnType<typeof useRunJourney>;
}) {
  const retry = () => void journey.refetch();
  if (journey.isPending)
    return (
      <div role="status">
        <span className="sr-only">{journeyCopy.loading}</span>
        <Skeleton aria-hidden="true" className="h-[32rem] w-full" />
      </div>
    );
  if (hasBlockingQueryError(journey) || !journey.data) {
    const missing = isMissingResource(journey.error);
    return (
      <RequestError
        error={journey.error}
        message={readFailure(journey.error, journeyCopy.unavailable)}
        presentation="blocking"
        {...(missing ? {} : { retry })}
      />
    );
  }
  if ('unavailable' in journey.data)
    return (
      <p className="text-[13px] text-muted-foreground">
        {journey.data.unavailable}
      </p>
    );
  return (
    <ReplayPlayerSection
      key={journey.data.attempt}
      runId={runId}
      journey={journey.data}
    />
  );
}

function ReplayPlayerSection({
  runId,
  journey,
}: {
  runId: string;
  journey: Journey;
}) {
  const report = useMemo(() => journeyReport(journey), [journey]);
  const browser = browserPart(journey.browser);
  const activity = useMemo(
    () => replayActivity(report, browser),
    [report, browser],
  );
  const replay = useReplay(report, activity);
  const [hovered, setHovered] = useState<readonly number[] | null>(null);
  const unavailableBrowser =
    journey.browser !== null && 'unavailable' in journey.browser
      ? journey.browser.unavailable
      : null;

  if (report.order.length === 0 && browser === null) {
    return (
      <p className="text-[13px] text-muted-foreground">
        {unavailableBrowser ?? copy.noSteps}
      </p>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {unavailableBrowser === null ? null : (
        <p className="text-xs text-muted-foreground">{unavailableBrowser}</p>
      )}
      <SessionPlayer
        runId={runId}
        journey={journey}
        browser={browser}
        report={report}
        replay={replay}
        hovered={hovered}
        onHover={setHovered}
      />
    </div>
  );
}
