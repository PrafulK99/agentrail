'use client';

import { lazy, Suspense, useCallback, useMemo, useRef, useState } from 'react';
import type { SimulationRunHeader } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import type { useRunJourney } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { RequestError } from '../../components/feedback/request-error';
import { FlightPathView } from './journey-flight-path';
import { agentLabel } from './format';
import { browserCopy, journeyCopy as copy } from './copy';
import { browserPart, hasBrowserCard } from './journey-browser';
import { JourneyTimeline } from './journey-timeline';
import { journeyReport } from './journey-report';
import type { Journey } from './journey-view';
import { replayActivity } from './player-model';
import { useReplay } from './use-replay';
import { readFailure } from '../../lib/api-error-message';

// The Replay card's code is loaded lazily for journeys with a recording or recorded steps.
const JourneyBrowserCard = lazy(() =>
  import('./journey-browser-card').then((module) => ({
    default: module.JourneyBrowserCard,
  })),
);

/**
 * The attempt's journey: the
 * session-replay player first (with browser video/screenshots when captured,
 * or terminal playback for runs without a browser container), then its steps
 * on one clock. An attempt with no record says why, in the API's words.
 */
export function ExecutionJourney({
  header,
  duration,
  journey,
  onOpenLog,
}: {
  header: SimulationRunHeader;
  duration: string | null;
  journey: ReturnType<typeof useRunJourney>;
  onOpenLog: () => void;
}) {
  const retry = () => void journey.refetch();
  if (journey.isPending)
    return (
      <div role="status">
        <span className="sr-only">{copy.loading}</span>
        <Skeleton aria-hidden="true" className="h-96 w-full" />
      </div>
    );
  if (hasBlockingQueryError(journey) || !journey.data)
    return (
      <RequestError
        error={journey.error}
        message={readFailure(journey.error, copy.unavailable)}
        presentation="blocking"
        retry={retry}
      />
    );
  if ('unavailable' in journey.data)
    return (
      <p className="text-[13px] text-muted-foreground">
        {journey.data.unavailable}
      </p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {journey.isError ? (
        <RequestError
          error={journey.error}
          message={readFailure(journey.error, copy.unavailable)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {/* Another attempt's journey starts with its own first step chosen. */}
      <JourneyBody
        key={journey.data.attempt}
        runId={header.runId}
        agent={agentLabel(header.agent)}
        duration={duration}
        journey={journey.data}
        onOpenLog={onOpenLog}
      />
    </div>
  );
}

function JourneyBody({
  runId,
  agent,
  duration,
  journey,
  onOpenLog,
}: {
  runId: string;
  agent: string;
  duration: string | null;
  journey: Journey;
  onOpenLog: () => void;
}) {
  const report = useMemo(() => journeyReport(journey), [journey]);
  const activity = useMemo(
    () => replayActivity(report, browserPart(journey.browser)),
    [report, journey.browser],
  );
  const replay = useReplay(report, activity);
  const playerAnchor = useRef<HTMLDivElement>(null);
  const focusPlayer = useCallback(() => {
    playerAnchor.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, []);
  // The steps under the pointer or focus anywhere on the tab — a timeline
  // row, a strip segment, a flight-path box — lit everywhere they are drawn.
  const [hovered, setHovered] = useState<readonly number[] | null>(null);
  return (
    <>
      {journey.damagedLines.length > 0 ? (
        <Badge variant="warning" className="self-start">
          {copy.damaged(journey.damagedLines)}
        </Badge>
      ) : null}
      {/* The player first: always visible when a recording or recorded steps exist. */}
      {(journey.browser !== null && hasBrowserCard(journey.browser)) ||
      (journey.browser === null && report.order.length > 0) ? (
        <div ref={playerAnchor}>
          <Suspense
            fallback={
              <div role="status">
                <span className="sr-only">{browserCopy.loading}</span>
                <Skeleton aria-hidden="true" className="h-96 w-full" />
              </div>
            }
          >
            <JourneyBrowserCard
              runId={runId}
              agent={agent}
              duration={duration}
              journey={journey}
              browser={journey.browser}
              report={report}
              replay={replay}
              hovered={hovered}
              onHover={setHovered}
            />
          </Suspense>
        </div>
      ) : null}
      <JourneyTimeline
        runId={runId}
        journey={journey}
        report={report}
        replay={replay}
        hovered={hovered}
        onHover={setHovered}
        onOpenLog={onOpenLog}
      />
      {journey.browser !== null &&
      !('unavailable' in journey.browser) &&
      journey.browser.pages.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-3 rounded-md border bg-card p-4">
          <h2 className="text-sm font-semibold">{browserCopy.views.flight}</h2>
          <FlightPathView
            runId={runId}
            attempt={journey.attempt}
            browser={journey.browser}
            report={report}
            replay={replay}
            onPlay={focusPlayer}
            hovered={hovered}
            onHover={setHovered}
          />
        </section>
      ) : null}
    </>
  );
}
