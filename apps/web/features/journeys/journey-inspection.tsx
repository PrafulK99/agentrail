'use client';

import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { ArrowLeft, Flag, Play, RefreshCw, SquareTerminal } from 'lucide-react';
import type { JourneyInspection, JourneyStepPage } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { Button } from '@agentrail/ui/components/button';
import { CopyButton } from '@agentrail/ui/components/copy-button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { ApiError } from '../../api/errors';
import { useJourneyStepPages } from '../../api/journeys/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { PageLoading } from '../../components/feedback/page-loading';
import { ShellTopBarActions } from '../../components/layout/top-bar-actions';
import { TourPending } from '../tour/tour-pending';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure } from '../../lib/api-error-message';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { journeysCopy } from './copy';
import { inspectionCopy as copy } from './inspection-copy';
import { dateTime, durationLabel } from './format';
import { ActorMark, ActorSummary, KnownBy } from './parts';
import { entryText, whoBuilt } from './present';
import {
  buildJourneyView,
  journeyNarrative,
  stepFailed,
  type ObservedJourneyView,
} from './journey-view';
import { JourneyTimeline } from './journey-timeline';
import {
  EMPTY_EVENT_FILTERS,
  JourneyEvents,
  matchingEvents,
} from './journey-events';
import { JourneyInspector } from './journey-inspector';
import { JourneyMapView } from './journey-map-view';
import { mapCopy } from './map-copy';
import { JourneyReplay } from './journey-replay';
import { loadedJourney } from './loaded-journey';
import { useJourneyReplay } from './use-journey-replay';

// A deliberately held inspection snapshot, not another entity cache. Incoming
// query data only replaces it when the reader explicitly accepts the update.
export function JourneyInspectionSession({
  incoming,
  back,
  refreshing,
  refresh,
}: {
  incoming: JourneyInspection;
  back: string;
  refreshing: boolean;
  refresh: () => void;
}) {
  const [snapshot, setSnapshot] = useState(incoming);
  const [unread, setUnread] = useState(false);
  const changed =
    incoming.visualization.representation !==
    snapshot.visualization.representation;
  // No step of the held run was ever shown, so the update is not the reader's
  // to weigh: there is nothing of theirs to keep.
  if (unread && changed) {
    setUnread(false);
    setSnapshot(incoming);
  }
  return (
    <>
      <Button asChild variant="ghost" size="sm" className="-ml-2 self-start">
        <Link href={back}>
          <ArrowLeft aria-hidden="true" />
          {journeysCopy.backToList}
        </Link>
      </Button>
      <ShellTopBarActions>
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing}
          onClick={refresh}
        >
          <RefreshCw
            aria-hidden="true"
            data-icon="inline-start"
            className={refreshing ? 'motion-safe:animate-spin' : undefined}
          />
          {refreshing ? copy.refreshing : copy.refresh}
        </Button>
      </ShellTopBarActions>
      {changed ? (
        <div
          role="status"
          className="flex items-center justify-between gap-4 rounded-md border px-4 py-3"
        >
          <p className="text-sm">{copy.updateAvailable}</p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setSnapshot(incoming)}
          >
            {copy.applyUpdate}
          </Button>
        </div>
      ) : null}
      <JourneySteps
        key={snapshot.visualization.representation}
        inspection={snapshot}
        refresh={refresh}
        neverShown={() => {
          setUnread(true);
        }}
      />
    </>
  );
}

// Past this the page stops reading on its own: the graph, replay and filters
// work on steps in the browser, and a journey can hold 25,000.
const STEPS_READ_UNASKED = 1000;

type StepPages = ReturnType<typeof useJourneyStepPages>;

// Reads on, a page at a time, until the journey is whole or the bound is met;
// a failed read waits for Retry rather than asking again.
function useReadOn(pages: StepPages, read: number, replaced: boolean) {
  const { hasNextPage, isFetching, isFetchNextPageError } = pages;
  const { fetchNextPage } = pages;
  const reading =
    hasNextPage &&
    read < STEPS_READ_UNASKED &&
    !isFetchNextPageError &&
    !replaced;
  // `read` as well: a page that answers within a render shows no fetch at all.
  useEffect(() => {
    if (!reading || isFetching) return;
    void fetchNextPage({ cancelRefetch: false });
  }, [reading, isFetching, read, fetchNextPage]);
  return reading;
}

function JourneySteps({
  inspection,
  refresh,
  neverShown,
}: {
  inspection: JourneyInspection;
  refresh: () => void;
  neverShown: () => void;
}) {
  const pages = useJourneyStepPages(
    inspection.journey.id,
    inspection.visualization.representation,
  );
  const read = pages.data?.pages ?? [];
  // A later run replaced the journey: its first page answered for that run,
  // its cursor was refused, or its id is gone, as a journey that moved's is.
  // The journey's own read says whether there is a new one to apply, or where
  // it went, and the reader chooses when, as with any update.
  const otherRun =
    read[0] !== undefined &&
    read[0].representation !== inspection.visualization.representation;
  const replaced =
    otherRun ||
    (pages.error instanceof ApiError &&
      (pages.error.status === 404 ||
        (pages.isFetchNextPageError && pages.error.status === 400)));
  const reading = useReadOn(
    pages,
    read.reduce((steps, page) => steps + page.items.length, 0),
    replaced,
  );
  const reread = useEffectEvent(refresh);
  const unread = useEffectEvent(neverShown);
  useEffect(() => {
    if (replaced) reread();
  }, [replaced]);
  useEffect(() => {
    if (otherRun) unread();
  }, [otherRun]);
  // Never under this heading: those steps belong to another run's journey.
  if (pages.isPending || otherRun)
    return (
      <TourPending>
        <PageLoading
          label={journeysCopy.loadingJourney}
          presentation="summary"
        />
      </TourPending>
    );
  if ((hasBlockingQueryError(pages) && !replaced) || read.length === 0)
    return (
      <RequestError
        error={pages.error}
        message={readFailure(pages.error, journeysCopy.journeyUnavailable)}
        presentation="blocking"
        retry={() => void pages.refetch()}
      />
    );
  return (
    <InspectionView
      inspection={inspection}
      pages={read}
      reading={reading}
      replaced={replaced}
      more={pages}
    />
  );
}

function ReadMore({
  shown,
  total,
  replaced,
  more,
}: {
  shown: number;
  total: number;
  replaced: boolean;
  more: StepPages;
}) {
  return (
    <>
      {more.isFetchNextPageError ? (
        <RequestError
          error={more.error}
          message={readFailure(more.error, journeysCopy.journeyRefreshFailed)}
          presentation="refresh"
          {...(replaced ? {} : { retry: () => void more.fetchNextPage() })}
        />
      ) : null}
      <div
        role="status"
        className="flex items-center justify-between gap-4 rounded-lg border bg-muted/40 px-4 py-3"
      >
        <p className="text-sm">{copy.readSteps(shown, total)}</p>
        {replaced ? null : (
          <Button
            size="sm"
            variant="secondary"
            disabled={more.isFetchingNextPage}
            onClick={() => void more.fetchNextPage()}
          >
            {more.isFetchingNextPage ? copy.readingMore : copy.readMore}
          </Button>
        )}
      </div>
    </>
  );
}

type JourneyTab = 'trace' | 'map' | 'events';

// The open tab is in the address, so a shared or reloaded link keeps it.
function tabOf(value: string | null): JourneyTab {
  return value === 'map' || value === 'events' ? value : 'trace';
}

function InspectionView({
  inspection,
  pages,
  reading,
  replaced,
  more,
}: {
  inspection: JourneyInspection;
  pages: readonly JourneyStepPage[];
  reading: boolean;
  replaced: boolean;
  more: StepPages;
}) {
  const view = useMemo(
    () => buildJourneyView(loadedJourney(inspection, pages)),
    [inspection, pages],
  );
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const requestedId = params.get('event');
  const absent = requestedId !== null && !view.byId.has(requestedId);
  const missing = absent && !reading;
  const selectedId = absent ? null : requestedId;
  const tab = tabOf(params.get('view'));
  const [filters, setFilters] = useState(EMPTY_EVENT_FILTERS);
  const replay = useJourneyReplay(Math.max(0, view.end - view.start));
  const events = useMemo(() => matchingEvents(view, filters), [view, filters]);
  const matchingIds = useMemo(
    () => new Set(events.map((event) => event.step.eventId)),
    [events],
  );
  const failures = useMemo(
    () =>
      view.steps
        .filter((event) => stepFailed(event.step))
        .map((event) => ({ at: event.start - view.start, label: event.label })),
    [view],
  );
  function select(
    id: string | null,
    changes: Record<string, string | undefined> = {},
  ) {
    replace({ ...changes, event: id ?? undefined });
    replay.pause();
    // A step the replay has not reached yet moves the replay on to it.
    const event = id === null ? undefined : view.byId.get(id);
    if (
      event !== undefined &&
      replay.position !== null &&
      event.start - view.start > replay.position
    )
      replay.seek(event.start - view.start);
  }
  function explore(ids: string[]) {
    setFilters({ ...EMPTY_EVENT_FILTERS, region: new Set(ids) });
    const first = ids[0];
    if (first !== undefined) select(first);
  }
  // The map clears its own selection.
  const deselect = useEffectEvent(() => {
    if (tab === 'map' || selectedId === null) return false;
    setFilters((current) =>
      current.region === null ? current : { ...current, region: null },
    );
    select(null);
    return true;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]',
        )
      ) {
        return;
      }
      if (!deselect()) return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  function openTab(next: JourneyTab) {
    replace({ view: next === 'trace' ? undefined : next });
  }
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => openTab(tabOf(value))}
      // The page's own spacing, as before the tabs.
      className="gap-4"
    >
      {/* Above every tab: a milestone opens on the Trace tab, where its
          details are. */}
      <JourneyHeading
        view={view}
        replayable={!replay.reducedMotion && replay.duration > 0}
        onReplay={() => {
          openTab('trace');
          replay.seek(0);
          replay.play();
        }}
        onEvents={() => openTab('events')}
        onSelect={(id) => select(id, { view: undefined })}
      />
      <TabsList aria-label={mapCopy.views} className="w-full justify-start">
        <TabsTrigger value="trace">{mapCopy.trace}</TabsTrigger>
        <TabsTrigger value="map">{mapCopy.map}</TabsTrigger>
        <TabsTrigger value="events">{copy.eventsTab}</TabsTrigger>
      </TabsList>
      {missing ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-md border px-4 py-3 text-sm"
        >
          <span>
            {more.hasNextPage ? copy.selectedFurtherOn : copy.selectedMissing}
          </span>
          <Button variant="ghost" size="sm" onClick={() => select(null)}>
            {copy.dismiss}
          </Button>
        </div>
      ) : null}
      {more.hasNextPage && !reading ? (
        <ReadMore
          shown={view.steps.length}
          total={view.inspection.journey.steps}
          replaced={replaced}
          more={more}
        />
      ) : null}
      <TabsContent
        value="trace"
        className="text-[length:inherit] grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]"
      >
        <div data-tour="path" className="min-w-0">
          <JourneyTimeline
            view={view}
            selectedId={selectedId}
            matchingIds={matchingIds}
            playhead={replay.position}
            onSelect={select}
            onExplore={explore}
            footer={<JourneyReplay replay={replay} failures={failures} />}
          />
        </div>
        <JourneyInspector view={view} eventId={selectedId} onSelect={select} />
      </TabsContent>
      <TabsContent value="map" className="text-[length:inherit] min-w-0">
        <JourneyMapView
          view={view}
          onShowInTrace={(id) => select(id, { view: undefined })}
        />
      </TabsContent>
      <TabsContent value="events" className="text-[length:inherit] min-w-0">
        <JourneyEvents
          view={view}
          events={events}
          selectedId={selectedId}
          filters={filters}
          onFilters={setFilters}
          onSelect={(id) => select(id, { view: undefined })}
        />
      </TabsContent>
    </Tabs>
  );
}

function JourneyHeading({
  view,
  replayable,
  onReplay,
  onEvents,
  onSelect,
}: {
  view: ObservedJourneyView;
  replayable: boolean;
  onReplay: () => void;
  onEvents: () => void;
  onSelect: (id: string) => void;
}) {
  const { journey, visualization } = view.inspection;
  return (
    <div className="flex flex-col gap-4">
      <header data-tour="actor" className="flex min-w-0 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[4px] border bg-background">
          <ActorMark actor={journey.actor} className="size-6" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-xl font-semibold">
            <ActorSummary actor={journey.actor} />
          </h1>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1">
              <span className="truncate font-mono" title={journey.id}>
                {journey.id}
              </span>
              <CopyButton
                value={journey.id}
                labels={journeysCopy.copyLabels(journeysCopy.journeyId)}
              />
            </span>
            <MetaSeparator />
            <time dateTime={visualization.startedAt}>
              {dateTime.format(new Date(visualization.startedAt))}
            </time>
            <MetaSeparator />
            <span className="min-w-0 truncate">
              {journeysCopy.enteredAt}{' '}
              <span className="font-medium text-foreground">
                {entryText(journey.entry)}
              </span>
            </span>
          </span>
        </div>
      </header>
      <section
        aria-label={copy.summary}
        className="flex flex-col gap-4 rounded-md border px-5 py-4"
      >
        <p className="text-sm leading-6">{journeyNarrative(view)}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!replayable}
            onClick={onReplay}
          >
            <Play aria-hidden="true" data-icon="inline-start" />
            {copy.replayJourney}
          </Button>
          <Button variant="outline" size="sm" onClick={onEvents}>
            <SquareTerminal aria-hidden="true" data-icon="inline-start" />
            {copy.seeAllEvents}
          </Button>
        </div>
      </section>
      <JourneyFacts view={view} />
      {visualization.milestones.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {copy.milestones}
          </span>
          {visualization.milestones.map((milestone) => (
            <Button
              key={milestone.eventId}
              variant="outline"
              size="sm"
              onClick={() => onSelect(milestone.eventId)}
            >
              <Flag aria-hidden="true" data-icon="inline-start" />
              {copy.phase(milestone.phase)}
              {milestone.claimMs === null ? null : (
                <span className="inline-flex items-center gap-x-1.5 font-normal text-muted-foreground">
                  <MetaSeparator />
                  {copy.claimTime(durationLabel(milestone.claimMs))}
                </span>
              )}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// The journey's numbers, each shown once on the page, then who it was.
function JourneyFacts({ view }: { view: ObservedJourneyView }) {
  const { behaviour, journey, visualization } = view.inspection;
  const built = whoBuilt(behaviour);
  const linked = journey.diagnostic
    ? null
    : {
        proven: copy.share(journey.verified, journey.steps),
        inferred: journey.inferred.toLocaleString(),
      };
  return (
    <section
      aria-label={copy.facts}
      className="flex flex-col rounded-md border"
    >
      <dl className="grid grid-cols-2 border-b sm:grid-cols-3 lg:grid-cols-5">
        <Stat label={copy.journeyDuration}>
          {durationLabel(
            Date.parse(visualization.endedAt) -
              Date.parse(visualization.startedAt),
          )}
        </Stat>
        <Stat label={journeysCopy.steps}>{journey.steps.toLocaleString()}</Stat>
        <Stat label={journeysCopy.surfaces}>
          {journey.surfaces.length.toLocaleString()}
        </Stat>
        <Stat label={copy.proven} tip={tooltips.stepLinks}>
          {linked === null ? journeysCopy.diagnostic : linked.proven}
        </Stat>
        <Stat label={copy.inferredLine}>
          {linked === null ? journeysCopy.none : linked.inferred}
        </Stat>
      </dl>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 xl:grid-cols-5">
        <Fact
          label={copy.identity}
          tip={`${copy.identityHint}${journey.actor.basis === null ? '' : ` ${tooltips.actorBasis[journey.actor.basis]}`}`}
        >
          <span className="flex flex-col gap-1">
            <span>
              {journey.actor.basis === null
                ? journeysCopy.notIdentified
                : journeysCopy.basis(journey.actor.basis)}
            </span>
            {visualization.signatures > 0 ? (
              <span className="text-xs font-normal text-muted-foreground">
                {copy.signatureCount(visualization.signatures)}
              </span>
            ) : null}
          </span>
        </Fact>
        <Fact label={journeysCopy.harness} tip={journeysCopy.harnessHint}>
          {built.harness === null ? (
            <span className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                {built.mixed ?? built.missing}
              </span>
              {built.wire === null ? null : (
                <span className="text-xs font-normal text-muted-foreground">
                  {built.wire}
                </span>
              )}
            </span>
          ) : (
            <span className="flex flex-col gap-1">
              <KnownBy {...built.harness} />
              {[built.version, built.wire].map((line) =>
                line === null ? null : (
                  <span
                    key={line}
                    className="text-xs font-normal text-muted-foreground"
                  >
                    {line}
                  </span>
                ),
              )}
            </span>
          )}
          {built.operator === null ? null : (
            <span className="mt-1 flex flex-col gap-0.5 text-xs font-normal text-muted-foreground">
              <span>
                {journeysCopy.operator}: {built.operator.name}
              </span>
              <span>{built.operator.how}</span>
            </span>
          )}
        </Fact>
        <Fact label={journeysCopy.model}>
          {built.model === null ? (
            <span className="text-muted-foreground">{built.missing}</span>
          ) : (
            <span className="flex flex-col gap-1">
              <KnownBy
                name={built.model.name}
                basis={built.model.basis}
                mark="model"
              />
              {built.model.basis === 'observed' ? (
                <span className="text-xs font-normal text-muted-foreground">
                  {journeysCopy.modelPrecision(built.model.p)}
                </span>
              ) : null}
            </span>
          )}
        </Fact>
        <Fact label={copy.received}>
          <time dateTime={journey.lastReceivedAt}>
            {dateTime.format(new Date(journey.lastReceivedAt))}
          </time>
        </Fact>
        <Fact label={copy.computed}>
          <time dateTime={visualization.computedAt}>
            {dateTime.format(new Date(visualization.computedAt))}
          </time>
        </Fact>
      </dl>
      {built.disagreement === null ? null : (
        <Badge variant="warning" className="mx-5 mb-4 self-start">
          {built.disagreement}
        </Badge>
      )}
    </section>
  );
}

function Stat({
  label,
  tip,
  children,
}: {
  label: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 border-r px-5 py-3.5 last:border-r-0">
      <dt className="flex items-center gap-1 truncate text-[13px] text-muted-foreground">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(label)}>{tip}</InfoTip>
        )}
      </dt>
      <dd className="mt-0.5 truncate text-2xl leading-8 font-semibold tabular-nums">
        {children}
      </dd>
    </div>
  );
}

function Fact({
  label,
  tip,
  children,
}: {
  label: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(label)}>{tip}</InfoTip>
        )}
      </dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}
