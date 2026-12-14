'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ChartColumn,
  Map as MapIcon,
  Route,
  SquareTerminal,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import type { JourneySurface } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import {
  LaneChart,
  LaneChartBadge,
  LaneChartLegend,
  type LaneChartLane,
  type LaneChartSegment,
  type LaneChartTick,
  type LaneChartWindow,
} from '@agentrail/ui/components/lane-chart';
import { cn } from '@agentrail/ui/lib/utils';
import { durationLabel, offsetClock } from './format';
import {
  buildJourneyMap,
  errorWindow,
  type JourneyMap,
  type JourneyMapPlace,
  type JourneyMapVisit,
} from './journey-map';
import { dominantHost } from './journey-timeline';
import { stepFailed, type ObservedJourneyView } from './journey-view';
import { mapCopy as copy } from './map-copy';
import { SurfaceGlyph } from './parts';
import { actorName } from './present';

type Selection =
  | { kind: 'place'; place: string; visit: number | null }
  | { kind: 'burst'; id: string; from: number; to: number };

type Zoom = { origin: number; view: LaneChartWindow };

export function JourneyMapView({
  view,
  onShowInTrace,
}: {
  view: ObservedJourneyView;
  onShowInTrace: (eventId: string) => void;
}) {
  const map = useMemo(() => buildJourneyMap(view), [view]);
  const lanes = useMemo(() => map.places.map(laneOf), [map]);
  const segments = useMemo(
    () => map.visits.map((visit) => segmentOf(visit, map.origin)),
    [map],
  );
  const [errors, setErrors] = useState(false);
  const [returns, setReturns] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const frame = chartFrame(zoom, map);
  const ticks = useMemo(
    () => axisTicks(frame?.start ?? 0, frame?.end ?? map.duration),
    [map, frame],
  );
  const emphasised = useMemo(
    () =>
      errors || returns
        ? new Set(
            map.visits
              .filter(
                (visit) =>
                  (errors && visit.failed > 0) || (returns && visit.nth > 1),
              )
              .map((visit) => visitId(visit.number)),
          )
        : null,
    [map, errors, returns],
  );
  const chosen = selection?.kind === 'place' ? selection : null;
  const burst = selection?.kind === 'burst' ? selection : null;
  const place =
    chosen === null
      ? undefined
      : map.places.find((candidate) => candidate.key === chosen.place);
  useEffect(() => {
    if (selection === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]',
        )
      )
        return;
      event.preventDefault();
      setSelection(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection]);
  function selectVisit(number: number) {
    const visit = map.visits[number - 1];
    if (visit !== undefined)
      setSelection({ kind: 'place', place: visit.place.key, visit: number });
  }
  function show(next: LaneChartWindow | null) {
    if (
      next === null ||
      (next.start <= map.duration * 0.01 && next.end >= map.duration * 0.99)
    ) {
      setZoom(null);
      return;
    }
    setZoom({ origin: map.origin, view: next });
  }
  function selectBurst(run: { id: string; segmentIds: readonly string[] }) {
    let from = Number.POSITIVE_INFINITY;
    let to = Number.NEGATIVE_INFINITY;
    for (const id of run.segmentIds) {
      const number = visitNumber(id);
      if (number === null) continue;
      if (number < from) from = number;
      if (number > to) to = number;
    }
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    setSelection({ kind: 'burst', id: run.id, from, to });
  }
  return (
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
      <section
        aria-label={copy.title}
        className="min-w-0 rounded-lg border bg-background"
      >
        <header className="flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-2 border-b px-5 py-2.5">
          <MapIcon aria-hidden="true" className="size-4 shrink-0" />
          <h2 className="text-[15px] font-semibold whitespace-nowrap">
            {copy.title}
          </h2>
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {copy.summary(
              actorName(view.inspection.journey.actor),
              dominantHost(view.steps),
            )}
          </span>
          <MapFilters
            map={map}
            errors={errors}
            returns={returns}
            onErrors={(pressed) => {
              setErrors(pressed);
              const next = pressed ? errorWindow(map) : null;
              if (next !== null) show(next);
            }}
            onReturns={setReturns}
          />
        </header>
        <dl className="grid grid-cols-4 border-b">
          <Stat label={copy.places} value={map.places.length} />
          <Stat label={copy.visits} value={map.visits.length} />
          <Stat label={copy.returns} value={map.returns} />
          <Stat
            label={copy.errors}
            value={map.failed}
            failed={map.failed > 0}
          />
        </dl>
        <div className="px-0 pb-1.5">
          <LaneChart
            label={copy.chart}
            lanes={lanes}
            segments={segments}
            end={map.duration}
            ticks={ticks}
            view={frame}
            onViewChange={show}
            formatHops={copy.hops}
            burstName={copy.burstName}
            resetLabel={copy.wholeJourney}
            selectedBurstId={burst === null ? null : burst.id}
            onSelectBurst={selectBurst}
            selectedLaneId={chosen === null ? null : chosen.place}
            selectedSegmentId={selectedSegmentId(chosen)}
            emphasised={emphasised}
            onSelectLane={(key) =>
              setSelection({ kind: 'place', place: key, visit: null })
            }
            onSelectSegment={(id) => {
              const visit = map.visits.find(
                (candidate) => visitId(candidate.number) === id,
              );
              if (visit !== undefined) selectVisit(visit.number);
            }}
          />
        </div>
        <LaneChartLegend labels={copy.legend} className="border-t px-5 py-3" />
      </section>
      <MapAside
        map={map}
        burst={burst}
        place={place}
        chosen={chosen}
        onSelect={selectVisit}
        onClose={() => setSelection(null)}
        onShowInTrace={onShowInTrace}
      />
    </div>
  );
}

function chartFrame(
  zoom: Zoom | null,
  map: JourneyMap,
): LaneChartWindow | null {
  if (zoom === null || zoom.origin !== map.origin) return null;
  return zoom.view;
}

function selectedSegmentId(
  chosen: Extract<Selection, { kind: 'place' }> | null,
): string | null {
  if (chosen === null || chosen.visit === null) return null;
  return visitId(chosen.visit);
}

function MapFilters({
  map,
  errors,
  returns,
  onErrors,
  onReturns,
}: {
  map: JourneyMap;
  errors: boolean;
  returns: boolean;
  onErrors: (pressed: boolean) => void;
  onReturns: (pressed: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <FilterChip
        pressed={errors}
        onPressedChange={onErrors}
        count={map.failed.toLocaleString()}
        disabled={map.failed === 0}
        {...(map.failed === 0 ? { reason: copy.noErrors } : {})}
      >
        <TriangleAlert aria-hidden="true" className="size-3.5" />
        {copy.errors}
      </FilterChip>
      <FilterChip
        pressed={returns}
        onPressedChange={onReturns}
        count={map.returns.toLocaleString()}
        disabled={map.returns === 0}
        {...(map.returns === 0 ? { reason: copy.noReturns } : {})}
      >
        <Undo2 aria-hidden="true" className="size-3.5" />
        {copy.returns}
      </FilterChip>
    </div>
  );
}

function MapAside({
  map,
  burst,
  place,
  chosen,
  onSelect,
  onClose,
  onShowInTrace,
}: {
  map: JourneyMap;
  burst: Extract<Selection, { kind: 'burst' }> | null;
  place: JourneyMapPlace | undefined;
  chosen: Extract<Selection, { kind: 'place' }> | null;
  onSelect: (number: number) => void;
  onClose: () => void;
  onShowInTrace: (eventId: string) => void;
}) {
  const label =
    burst !== null
      ? copy.burstTitle(burst.from, burst.to)
      : place === undefined
        ? copy.path
        : place.full;
  return (
    <aside
      aria-label={label}
      className="min-w-0 self-start overflow-y-auto rounded-lg border bg-background xl:sticky xl:top-0 xl:max-h-[calc(100dvh-5.5rem-var(--ask-coon-clearance,5.5rem)-var(--app-banner-height,0px))]"
    >
      {burst !== null ? (
        <BurstList
          map={map}
          from={burst.from}
          to={burst.to}
          onSelect={onSelect}
          onClose={onClose}
        />
      ) : place === undefined ? (
        <PathList map={map} onSelect={onSelect} />
      ) : (
        <PlaceDetail
          key={place.key}
          map={map}
          place={place}
          visit={chosen === null ? null : chosen.visit}
          onSelectVisit={onSelect}
          onClose={onClose}
          onShowInTrace={onShowInTrace}
        />
      )}
    </aside>
  );
}

function Stat({
  label,
  value,
  failed = false,
}: {
  label: string;
  value: string | number;
  failed?: boolean;
}) {
  return (
    <div className="min-w-0 border-r px-5 py-3.5 last:border-r-0">
      <dt className="truncate text-[13px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'mt-0.5 truncate text-2xl leading-8 font-semibold tabular-nums',
          failed ? 'text-[var(--tone-error-ink)]' : undefined,
        )}
      >
        {typeof value === 'number' ? value.toLocaleString() : value}
      </dd>
    </div>
  );
}

function BurstList({
  map,
  from,
  to,
  onSelect,
  onClose,
}: {
  map: JourneyMap;
  from: number;
  to: number;
  onSelect: (number: number) => void;
  onClose: () => void;
}) {
  const visits = map.visits.filter(
    (visit) => visit.number >= from && visit.number <= to,
  );
  const opening = visits[0];
  const closing = visits.at(-1);
  return (
    <>
      <PanelHead
        icon={<Route aria-hidden="true" />}
        title={copy.burstTitle(from, to)}
        detail={
          opening === undefined || closing === undefined
            ? copy.hops(visits.length)
            : [
                copy.hops(visits.length),
                copy.between(
                  offsetClock(opening.start),
                  offsetClock(closing.end),
                ),
              ].join(' · ')
        }
        action={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copy.close}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        }
      />
      <div className="flex flex-col gap-3.5 px-4 pt-3 pb-4">
        <VisitList visits={visits} onSelect={onSelect} />
        <p className="text-xs text-muted-foreground">{copy.burstHint}</p>
      </div>
    </>
  );
}

function VisitList({
  visits,
  onSelect,
}: {
  visits: readonly JourneyMapVisit[];
  onSelect: (number: number) => void;
}) {
  return (
    <ol className="relative flex flex-col before:absolute before:top-[18px] before:bottom-[18px] before:left-[11px] before:w-px before:bg-border">
      {visits.map((visit) => (
        <li key={visit.number}>
          <button
            type="button"
            onClick={() => onSelect(visit.number)}
            className="-mx-2 grid w-[calc(100%+1rem)] cursor-pointer grid-cols-[22px_16px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[4px] px-2 py-1.5 text-left hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
          >
            <LaneChartBadge
              returning={visit.nth > 1}
              flagged={visit.failed > 0}
              className="relative"
            >
              {visit.number.toLocaleString()}
            </LaneChartBadge>
            <PlaceGlyph
              glyph={visit.place.glyph}
              className="text-[var(--color-icon-secondary)]"
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[13px] font-medium">
                {visit.place.full}
              </span>
              <span className="truncate text-xs text-muted-foreground tabular-nums">
                {[
                  copy.offset(offsetClock(visit.start)),
                  copy.stepCount(visit.steps.length),
                  ...(visit.nth > 1 ? [copy.nthVisit(visit.nth)] : []),
                ].join(' · ')}
              </span>
            </span>
            {visit.failed > 0 ? (
              <Badge variant="error" className="tabular-nums">
                {visit.failed.toLocaleString()}
              </Badge>
            ) : (
              <span />
            )}
          </button>
        </li>
      ))}
    </ol>
  );
}

function PathList({
  map,
  onSelect,
}: {
  map: JourneyMap;
  onSelect: (number: number) => void;
}) {
  return (
    <>
      <PanelHead
        icon={<Route aria-hidden="true" />}
        title={copy.path}
        detail={copy.pathSummary(
          map.visits.length,
          map.places.length,
          durationLabel(map.duration),
        )}
      />
      <div className="flex flex-col gap-3.5 px-4 pt-3 pb-4">
        <VisitList visits={map.visits} onSelect={onSelect} />
      </div>
    </>
  );
}

function PlaceDetail({
  map,
  place,
  visit,
  onSelectVisit,
  onClose,
  onShowInTrace,
}: {
  map: JourneyMap;
  place: JourneyMapPlace;
  visit: number | null;
  onSelectVisit: (number: number) => void;
  onClose: () => void;
  onShowInTrace: (eventId: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const chosen =
    place.visits.find((candidate) => candidate.number === visit) ??
    place.visits[0];
  // The step picked in the chosen visit, else that visit's first.
  const target =
    picked !== null &&
    chosen?.steps.some((event) => event.step.eventId === picked) === true
      ? picked
      : chosen?.steps[0]?.step.eventId;
  return (
    <>
      <PanelHead
        icon={<PlaceGlyph glyph={place.glyph} />}
        title={place.full}
        detail={place.glyph === 'edge' ? place.detail : place.name}
        action={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copy.close}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        }
      />
      <div className="flex flex-col gap-3.5 px-4 pt-3 pb-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
          <Figure label={copy.visits} value={place.visits.length} />
          <Figure label={copy.steps} value={place.steps} />
          <Figure label={copy.timeThere} value={durationLabel(place.time)} />
          <Figure
            label={copy.failedSteps}
            value={place.failed}
            failed={place.failed > 0}
          />
        </dl>
        {place.visits.map((stay) => (
          <section
            key={stay.number}
            aria-label={copy.visitTitle(stay.number, stay.nth)}
            className={cn(
              'flex flex-col',
              stay.number === chosen?.number
                ? '-ml-3 pl-2.5 shadow-[inset_2px_0_0_var(--color-tab-indicator)]'
                : undefined,
            )}
          >
            <button
              type="button"
              onClick={() => onSelectVisit(stay.number)}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] pt-0.5 text-left text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus-ring)]"
            >
              <span className="text-[13px] font-semibold text-foreground">
                {copy.visitTitle(stay.number, stay.nth)}
              </span>
              <span className="tabular-nums">
                {copy.between(offsetClock(stay.start), offsetClock(stay.end))}
              </span>
            </button>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {cameAndWent(map, stay)}
            </p>
            <ul className="mt-1.5 flex flex-col">
              {stay.steps.map((event) => {
                const failed = stepFailed(event.step);
                const status = event.step.http?.status ?? null;
                // A failed MCP call can still have been answered 200.
                const outcome =
                  event.step.mcp?.failed === true
                    ? copy.failed
                    : status === null
                      ? null
                      : String(status);
                return (
                  <li key={event.step.eventId}>
                    <button
                      type="button"
                      aria-pressed={target === event.step.eventId}
                      aria-label={copy.pickStep(event.label)}
                      onClick={() => {
                        setPicked(event.step.eventId);
                        onSelectVisit(stay.number);
                      }}
                      className="grid w-full cursor-pointer grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-2 border-t border-[var(--color-border-subtle)] px-1 py-1.5 text-left text-[12.5px] leading-[17px] hover:bg-[var(--color-bg-highlight)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-focus-ring)] aria-pressed:bg-[var(--color-bg-selected)]"
                    >
                      <span className="font-numeric text-[11.5px] text-muted-foreground tabular-nums">
                        {copy.offset(offsetClock(event.start - map.origin))}
                      </span>
                      <span
                        className={cn(
                          'truncate',
                          failed ? 'text-[var(--tone-error-ink)]' : undefined,
                        )}
                        title={event.label}
                      >
                        {event.label}
                      </span>
                      {outcome === null ? (
                        <span />
                      ) : (
                        <Badge
                          variant={failed ? 'error' : 'neutral'}
                          className="tabular-nums"
                        >
                          {outcome}
                        </Badge>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {target === undefined ? null : (
          // Stays in view below a long list of steps.
          <div className="sticky bottom-0 -mx-4 -mb-4 border-t bg-background px-4 py-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onShowInTrace(target)}
            >
              <ChartColumn aria-hidden="true" />
              {copy.showInTrace}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

// Where the agent came from and went next; visit numbers count from one.
function cameAndWent(map: JourneyMap, visit: JourneyMapVisit) {
  const before = map.visits[visit.number - 2];
  const after = map.visits[visit.number];
  return [
    before === undefined ? copy.began : copy.cameFrom(before.place.full),
    after === undefined ? copy.ended : copy.wentTo(after.place.full),
  ].join(' · ');
}

function PanelHead({
  icon,
  title,
  detail,
  action,
}: {
  icon: ReactNode;
  title: string;
  detail: string | null;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-14 items-center gap-2.5 border-b py-2.5 pr-3 pl-4">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[4px] border text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <h2 className="truncate text-sm font-semibold" title={title}>
          {title}
        </h2>
        {detail === null ? null : (
          <span className="truncate text-xs text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
      {action}
    </div>
  );
}

function Figure({
  label,
  value,
  failed = false,
}: {
  label: string;
  value: string | number;
  failed?: boolean;
}) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'text-lg leading-6 font-semibold tabular-nums',
          failed ? 'text-[var(--tone-error-ink)]' : undefined,
        )}
      >
        {typeof value === 'number' ? value.toLocaleString() : value}
      </dd>
    </div>
  );
}

function PlaceGlyph({
  glyph,
  className,
}: {
  glyph: JourneySurface | 'cli';
  className?: string;
}) {
  if (glyph === 'cli')
    return (
      <SquareTerminal
        aria-hidden="true"
        className={cn('size-3.5 shrink-0', className)}
      />
    );
  return (
    <SurfaceGlyph
      surface={glyph}
      {...(className === undefined ? {} : { className })}
    />
  );
}

function laneOf(place: JourneyMapPlace): LaneChartLane {
  return {
    id: place.key,
    label: place.name,
    sublabel: [place.detail, copy.visitCount(place.visits.length)]
      .filter((part) => part !== null)
      .join(' · '),
    icon: <PlaceGlyph glyph={place.glyph} />,
    flags: place.failed,
    name: copy.laneName(place.full, place.visits.length, place.failed),
  };
}

const visitId = (number: number) => `visit-${String(number)}`;

function segmentOf(visit: JourneyMapVisit, origin: number): LaneChartSegment {
  return {
    id: visitId(visit.number),
    laneId: visit.place.key,
    start: visit.start,
    end: visit.end,
    badge: visit.number.toLocaleString(),
    returning: visit.nth > 1,
    flagged: visit.failed > 0,
    marks: visit.steps.map((event) => ({
      at: Math.max(0, event.start - origin),
      flagged: stepFailed(event.step),
    })),
    name: copy.visitName(
      visit.number,
      visit.place.full,
      visit.nth,
      visit.steps.length,
      visit.failed,
    ),
  };
}

// Axis steps: the first that marks the journey at most five times.
const TICK_STEPS = [
  1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 15_000,
  30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000,
  7_200_000, 10_800_000, 21_600_000, 43_200_000, 86_400_000,
];

// Round marks from the start, then the journey's length at its end, unless
// a round mark sits too close to it to read.
function axisTicks(start: number, end: number): LaneChartTick[] {
  const duration = end - start;
  if (duration <= 0) return [{ at: start, label: tickLabel(start) }];
  const step =
    TICK_STEPS.find((candidate) => duration / candidate <= 5) ?? duration;
  const ticks: LaneChartTick[] = [];
  const first = Math.ceil(start / step) * step;
  for (let at = first; at < end - step * 0.4; at += step)
    ticks.push({ at, label: tickLabel(at) });
  const opening = ticks[0];
  if (opening === undefined || opening.at - start > step * 0.4)
    ticks.unshift({ at: start, label: tickLabel(start) });
  ticks.push({
    at: end,
    label: start === 0 ? durationLabel(end) : tickLabel(end),
  });
  return ticks;
}

function visitNumber(id: string) {
  if (!id.startsWith('visit-')) return null;
  const number = Number(id.slice('visit-'.length));
  return Number.isInteger(number) && number > 0 ? number : null;
}

// "0s", "500ms", "30s", "2m", "1h": a round mark needs no remainder.
function tickLabel(milliseconds: number) {
  if (milliseconds === 0) return '0s';
  if (milliseconds < 1000) return durationLabel(milliseconds);
  const seconds = milliseconds / 1000;
  if (seconds < 60) return `${seconds.toLocaleString()}s`;
  if (seconds % 3600 === 0) return `${(seconds / 3600).toLocaleString()}h`;
  if (seconds % 60 === 0 && seconds < 3600)
    return `${(seconds / 60).toLocaleString()}m`;
  return durationLabel(milliseconds);
}
