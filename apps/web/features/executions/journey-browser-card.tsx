'use client';

import type { SimulationJourneyBrowser } from '@agentrail/contracts';
import { browserCopy as copy } from './copy';
import { browserPart } from './journey-browser';
import type { JourneyReport } from './journey-report';
import type { Journey } from './journey-view';
import { SessionPlayer } from './session-player';
import type { useReplay } from './use-replay';

/** The recording above the waterfall, always visible when recorded steps or browser capture exist. */
export function JourneyBrowserCard({
  runId,
  agent,
  duration,
  journey,
  browser,
  report,
  replay,
  hovered,
  onHover,
}: {
  runId: string;
  agent: string;
  duration: string | null;
  journey: Journey;
  browser: SimulationJourneyBrowser | null;
  report: JourneyReport;
  replay: ReturnType<typeof useReplay>;
  hovered: readonly number[] | null;
  onHover: (steps: readonly number[] | null) => void;
}) {
  const unavailable =
    browser !== null && 'unavailable' in browser ? browser.unavailable : null;
  const activeBrowser = browserPart(browser);

  if (unavailable !== null && report.order.length === 0) {
    return <p className="text-sm text-muted-foreground">{unavailable}</p>;
  }

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-md border bg-card p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{copy.watchAgent(agent)}</h2>
        <p className="text-xs text-muted-foreground">
          {copy.replaySummary(duration, activeBrowser?.pages.length ?? 0)}
        </p>
      </div>
      {unavailable === null ? null : (
        <p className="text-xs text-muted-foreground">{unavailable}</p>
      )}
      <SessionPlayer
        runId={runId}
        journey={journey}
        browser={activeBrowser}
        report={report}
        replay={replay}
        hovered={hovered}
        onHover={onHover}
      />
    </section>
  );
}
