'use client';

import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ListFilter, X } from 'lucide-react';
import {
  JOURNEY_PLACEMENTS,
  type JourneyStepContext,
  type JourneySurface,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { Input } from '@agentrail/ui/components/input';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
  TableState,
} from '@agentrail/ui/components/table';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { journeysCopy } from './copy';
import { inspectionCopy as copy } from './inspection-copy';
import { elapsed } from './format';
import type { ObservedJourneyView, ObservedStep } from './journey-view';
import { SurfaceGlyph } from './parts';
import { PlacementBadge } from './placement-badge';

export type EventFilters = {
  q: string;
  errorsOnly: boolean;
  surface: JourneySurface | 'all';
  placement: JourneyStepContext['placement'] | 'all';
  region: ReadonlySet<string> | null;
};
export const EMPTY_EVENT_FILTERS: EventFilters = {
  q: '',
  errorsOnly: false,
  surface: 'all',
  placement: 'all',
  region: null,
};
export function matchingEvents(
  view: ObservedJourneyView,
  filters: EventFilters,
) {
  const q = filters.q.trim().toLowerCase();
  return view.steps.filter(
    (event) =>
      (!q || event.search.includes(q)) &&
      (!filters.errorsOnly ||
        (event.step.http?.status !== null &&
          event.step.http?.status !== undefined &&
          event.step.http.status >= 400)) &&
      (filters.surface === 'all' || event.step.surface === filters.surface) &&
      (filters.placement === 'all' ||
        (!event.step.diagnostic &&
          event.step.context.placement === filters.placement)) &&
      (filters.region === null || filters.region.has(event.step.eventId)),
  );
}

const PAGE_SIZE = 50;

// The Events tab: every recorded step in order, narrowed by the filter
// sheet. Choosing a row opens that step in the Trace.
export function JourneyEvents({
  view,
  events,
  selectedId,
  filters,
  onFilters,
  onSelect,
}: {
  view: ObservedJourneyView;
  events: ObservedStep[];
  selectedId: string | null;
  filters: EventFilters;
  onFilters: (filters: EventFilters) => void;
  onSelect: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const [sheet, setSheet] = useState(false);
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(events.length / PAGE_SIZE) - 1),
  );
  const start = currentPage * PAGE_SIZE;
  function filter(next: EventFilters) {
    setPage(0);
    onFilters(next);
  }
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={copy.observed}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] text-[var(--color-text-secondary)] tabular-nums">
          {copy.resultCount(events.length, view.steps.length)}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={sheet}
          onClick={() => setSheet(true)}
        >
          <ListFilter aria-hidden="true" data-icon="inline-start" />
          {journeysCopy.filter}
        </Button>
      </div>
      {filters.region !== null ? (
        <div className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
          <span>{copy.region}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => filter({ ...filters, region: null })}
          >
            <X aria-hidden="true" />
            {copy.clearRegion}
          </Button>
        </div>
      ) : null}
      <Table presentation="people">
        <TableHeader>
          <TableRow>
            <TableHead className="w-12">{copy.number}</TableHead>
            <TableHead className="w-20">{copy.elapsed}</TableHead>
            <TableHead className="w-36">{copy.source}</TableHead>
            <TableHead>{copy.action}</TableHead>
            <TableHead className="w-32">{copy.placementLabel}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.slice(start, start + PAGE_SIZE).map((event) => {
            const { step } = event;
            return (
              <TableRow
                key={step.eventId}
                data-state={
                  step.eventId === selectedId ? 'selected' : undefined
                }
              >
                <TableCell className="text-xs text-muted-foreground tabular-nums">
                  {(event.index + 1).toLocaleString()}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  <time dateTime={step.at}>
                    +{elapsed(view.inspection.visualization.startedAt, step.at)}
                  </time>
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <SurfaceGlyph surface={step.surface} />
                    {journeysCopy.surfaceLabel(step.surface)}
                  </span>
                </TableCell>
                <TableCell className="max-w-0">
                  <TableRowLink>
                    <button
                      type="button"
                      className="block max-w-full truncate text-left font-medium"
                      onClick={() => onSelect(step.eventId)}
                      aria-label={copy.inspect(event.index, event.label)}
                    >
                      {event.label}
                    </button>
                  </TableRowLink>
                </TableCell>
                <TableCell>
                  <PlacementBadge
                    placement={step.context.placement}
                    diagnostic={step.diagnostic}
                  />
                </TableCell>
              </TableRow>
            );
          })}
          {events.length === 0 ? (
            <TableState
              columns={5}
              state="empty"
              title={copy.noEvents}
              illustration={<RaccoonIllustration />}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => filter(EMPTY_EVENT_FILTERS)}
                >
                  {copy.clearFilters}
                </Button>
              }
            />
          ) : null}
        </TableBody>
      </Table>
      {events.length > PAGE_SIZE ? (
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {copy.page(
              start + 1,
              Math.min(start + PAGE_SIZE, events.length),
              events.length,
            )}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={copy.previousPage}
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={copy.nextPage}
              disabled={start + PAGE_SIZE >= events.length}
              onClick={() => setPage(currentPage + 1)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}
      <EventFilterSheet
        open={sheet}
        lanes={view.lanes}
        filters={filters}
        onOpenChange={setSheet}
        onApply={(next) => {
          filter(next);
          setSheet(false);
        }}
      />
    </section>
  );
}

// The event filters, edited as a copy: Show results applies them, closing
// drops the copy. The timeline group a reader picked stays as it was.
function EventFilterSheet({
  open,
  lanes,
  filters,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  lanes: readonly JourneySurface[];
  filters: EventFilters;
  onOpenChange: (open: boolean) => void;
  onApply: (filters: EventFilters) => void;
}) {
  const [seenOpen, setSeenOpen] = useState(open);
  const [draft, setDraft] = useState(filters);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) setDraft(filters);
  }
  const revise = (changes: Partial<EventFilters>) =>
    setDraft((current) => ({ ...current, ...changes }));
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{journeysCopy.filtersTitle}</SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-6">
          <section className="flex flex-col gap-3">
            <h3 className="text-[13px] font-semibold">{copy.searchTitle}</h3>
            <Input
              type="search"
              name="event-search"
              autoComplete="off"
              value={draft.q}
              onChange={(event) => revise({ q: event.target.value })}
              aria-label={copy.search}
              placeholder={copy.search}
            />
          </section>
          <SheetSection title={copy.source}>
            <FilterChip
              pressed={draft.surface === 'all'}
              onPressedChange={() => revise({ surface: 'all' })}
            >
              {copy.allSources}
            </FilterChip>
            {lanes.map((lane) => (
              <FilterChip
                key={lane}
                pressed={draft.surface === lane}
                onPressedChange={() => revise({ surface: lane })}
              >
                <SurfaceGlyph surface={lane} />
                {journeysCopy.surfaceLabel(lane)}
              </FilterChip>
            ))}
          </SheetSection>
          <SheetSection title={copy.placementLabel}>
            <FilterChip
              pressed={draft.placement === 'all'}
              onPressedChange={() => revise({ placement: 'all' })}
            >
              {copy.allPlacements}
            </FilterChip>
            {JOURNEY_PLACEMENTS.map((placement) => (
              <FilterChip
                key={placement}
                pressed={draft.placement === placement}
                onPressedChange={() => revise({ placement })}
              >
                {copy.placement(placement)}
              </FilterChip>
            ))}
          </SheetSection>
          <SheetSection title={copy.errorsTitle}>
            <FilterChip
              pressed={draft.errorsOnly}
              onPressedChange={(errorsOnly) => revise({ errorsOnly })}
            >
              {copy.errorsOnly}
            </FilterChip>
          </SheetSection>
        </SheetBody>
        <SheetFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setDraft({ ...EMPTY_EVENT_FILTERS, region: draft.region })
            }
          >
            {journeysCopy.resetFilters}
          </Button>
          <Button type="button" onClick={() => onApply(draft)}>
            {journeysCopy.showResults}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function SheetSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-[13px] font-semibold">{title}</h3>
      <div
        role="group"
        aria-label={title}
        className="flex flex-wrap items-center gap-1.5"
      >
        {children}
      </div>
    </section>
  );
}
