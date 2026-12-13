'use client';

import { useId, useRef } from 'react';
import Link from 'next/link';
import { useLocationSearch } from '../../lib/url-state';
import { journeyHref } from './navigation';
import type { Journey } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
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
import { cn } from '@agentrail/ui/lib/utils';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { apiCopy } from '../../copy/api';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { journeysCopy as copy } from './copy';
import { dateTime, placeOf, timeAgo } from './format';
import { ActorMark, SurfaceGlyph } from './parts';
import { actorName } from './present';

const COLUMNS = 6;

export function JourneyTable({
  journeys,
  site,
  now,
  loading,
  failed,
  onRetry,
  empty,
  noMatches,
  admin,
  setupDisabled,
  onSetup,
  onClear,
}: {
  journeys: readonly Journey[];
  site: string;
  now: number;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  empty: boolean;
  noMatches: boolean;
  admin: boolean;
  setupDisabled: boolean;
  onSetup: (button: HTMLButtonElement) => void;
  onClear: () => void;
}) {
  return (
    <Table presentation="people">
      <TableHeader data-tour="stopped">
        <TableRow>
          <TableHead>{copy.who}</TableHead>
          <TableHead>
            <span className="inline-flex items-center gap-1">
              {copy.location}
              <InfoTip label={copy.locationAbout}>{copy.locationHint}</InfoTip>
            </span>
          </TableHead>
          <TableHead>{copy.touched}</TableHead>
          <TableHead className="w-24">{copy.steps}</TableHead>
          <TableHead>
            <span className="inline-flex items-center gap-1">
              {copy.pathEvidence}
              <InfoTip label={aboutLabel(copy.pathEvidence)}>
                {tooltips.stepLinks}
              </InfoTip>
            </span>
          </TableHead>
          <TableHead className="whitespace-nowrap">{copy.lastActive}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {journeys.map((journey) => (
          <JourneyRow
            key={journey.id}
            journey={journey}
            site={site}
            now={now}
          />
        ))}
        {loading ? <JourneyTableLoading /> : null}
        {failed ? (
          <TableState
            columns={COLUMNS}
            state="error"
            title={copy.unavailable}
            illustration={<RaccoonIllustration />}
            action={
              <Button size="sm" variant="secondary" onClick={onRetry}>
                {apiCopy.retry}
              </Button>
            }
          />
        ) : null}
        {empty ? (
          <TableState
            columns={COLUMNS}
            state="empty"
            title={copy.empty}
            {...(admin ? {} : { description: copy.emptyMember })}
            illustration={<RaccoonIllustration />}
            {...(admin
              ? {
                  action: (
                    <Button
                      size="sm"
                      disabled={setupDisabled}
                      onClick={(event) => onSetup(event.currentTarget)}
                    >
                      {copy.emptySetup}
                    </Button>
                  ),
                }
              : {})}
          />
        ) : null}
        {noMatches ? (
          <TableState
            columns={COLUMNS}
            state="empty"
            title={copy.noMatches}
            illustration={<RaccoonIllustration />}
            action={
              <Button size="sm" variant="secondary" onClick={onClear}>
                {copy.clearFilters}
              </Button>
            }
          />
        ) : null}
      </TableBody>
    </Table>
  );
}

function JourneyRow({
  journey,
  site,
  now,
}: {
  journey: Journey;
  site: string;
  now: number;
}) {
  const detailsId = useId();
  const rowLinkRef = useRef<HTMLAnchorElement>(null);
  const name = actorName(journey.actor);
  const params = useLocationSearch();
  const href = journeyHref(journey.id, params);
  const host = journey.entry.http?.host ?? null;
  const basis =
    journey.actor.basis === null
      ? copy.notIdentified
      : copy.basis(journey.actor.basis);
  const place = placeOf(journey.location);
  const surfaceItems = journey.surfaces.map((surface) => ({
    surface,
    label:
      surface === 'auth' && journey.actor.signedIn
        ? copy.signedInOn(site)
        : copy.surfaceLabel(surface),
  }));
  const rowDetails = [place?.full, ...surfaceItems.map((item) => item.label)]
    .filter((value): value is string => Boolean(value))
    .join('. ');
  const openRow = () => {
    rowLinkRef.current?.click();
  };
  return (
    <TableRow className="hover:bg-[var(--color-bg-highlight)] [&_td]:py-[14px]">
      <TableCell className="max-w-[356px]">
        <span className="flex min-w-0 items-center gap-3">
          <TableRowLink>
            <Link
              ref={rowLinkRef}
              href={href}
              prefetch={false}
              aria-describedby={rowDetails ? detailsId : undefined}
              className="flex min-w-0 items-center gap-3 text-left"
            >
              <ActorMark actor={journey.actor} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm leading-5 font-medium">
                  {name}
                </span>
                <span className="truncate text-xs leading-[17px] font-normal text-[var(--color-text-tertiary)]">
                  {host === null ? basis : `${basis} · ${host}`}
                </span>
              </span>
            </Link>
          </TableRowLink>
          {rowDetails ? (
            <span id={detailsId} className="sr-only">
              {rowDetails}
            </span>
          ) : null}
        </span>
      </TableCell>
      <TableCell className="max-w-[180px]">
        <JourneyPlace place={place} onActivate={openRow} />
      </TableCell>
      <TableCell>
        <span className="flex items-center gap-2">
          {surfaceItems.map(({ surface, label }) => (
            <SurfaceMark
              key={surface}
              label={label}
              surface={surface}
              onActivate={openRow}
            />
          ))}
        </span>
      </TableCell>
      <TableCell className="text-sm leading-5 font-semibold tabular-nums">
        {journey.steps.toLocaleString()}
      </TableCell>
      <TableCell>
        <StepLinks journey={journey} />
      </TableCell>
      <TableCell className="text-[13px] leading-[19px] text-[var(--color-text-secondary)]">
        <time
          dateTime={journey.lastReceivedAt}
          title={dateTime.format(new Date(journey.lastReceivedAt))}
        >
          {timeAgo(journey.lastReceivedAt, now)}
        </time>
      </TableCell>
    </TableRow>
  );
}

function SurfaceMark({
  surface,
  label,
  onActivate,
}: {
  surface: Journey['surfaces'][number];
  label: string;
  onActivate: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={label}
          title={label}
          onClick={onActivate}
          className="relative z-10 inline-flex cursor-pointer items-center justify-center rounded-sm p-0.5 text-[var(--color-icon-secondary)]"
        >
          <SurfaceGlyph surface={surface} className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

// The country, with the city and region in its tooltip.
function JourneyPlace({
  place,
  onActivate,
}: {
  place: ReturnType<typeof placeOf>;
  onActivate: () => void;
}) {
  if (place === null)
    return (
      <span className="text-[13px] leading-[19px] text-[var(--color-text-tertiary)]">
        {copy.locationNotRecorded}
      </span>
    );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          title={place.full}
          onClick={onActivate}
          className="relative z-10 block cursor-pointer truncate text-[13px] leading-[19px] text-[var(--color-text-secondary)]"
        >
          {place.country ?? place.local}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{place.full}</TooltipContent>
    </Tooltip>
  );
}

const MAX_STEP_PILLS = 12;

type StepLinkPart = 'proven' | 'inferred' | 'ambiguous';

const STEP_PILL_TONE: Record<StepLinkPart, string> = {
  proven: 'bg-[var(--dot-success)]',
  inferred: 'bg-[var(--color-border-strong)]',
  ambiguous: 'bg-[var(--dot-warning)]',
};

function stepLinkPills(
  verified: number,
  inferred: number,
  ambiguous: number,
): readonly StepLinkPart[] {
  const entries: { key: StepLinkPart; value: number }[] = [
    { key: 'proven', value: Math.max(0, verified) },
    { key: 'inferred', value: Math.max(0, inferred) },
    { key: 'ambiguous', value: Math.max(0, ambiguous) },
  ];
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  if (total === 0) return [];
  const counts =
    total <= MAX_STEP_PILLS
      ? entries.map((entry) => ({ key: entry.key, pills: entry.value }))
      : (() => {
          const exact = entries.map((entry) => ({
            ...entry,
            quota: (entry.value / total) * MAX_STEP_PILLS,
          }));
          const allocated = exact.map((entry) => ({
            ...entry,
            pills: entry.value > 0 ? Math.max(1, Math.floor(entry.quota)) : 0,
          }));
          let assigned = allocated.reduce((sum, entry) => sum + entry.pills, 0);
          while (assigned < MAX_STEP_PILLS) {
            const best = allocated
              .filter((entry) => entry.value > 0)
              .sort((a, b) => b.quota - b.pills - (a.quota - a.pills))[0];
            if (!best) break;
            best.pills += 1;
            assigned += 1;
          }
          while (assigned > MAX_STEP_PILLS) {
            const best = allocated
              .filter((entry) => entry.pills > 1)
              .sort((a, b) => a.quota - a.pills - (b.quota - b.pills))[0];
            if (!best) break;
            best.pills -= 1;
            assigned -= 1;
          }
          return allocated;
        })();
  const pills: StepLinkPart[] = [];
  for (const entry of counts) {
    for (let i = 0; i < entry.pills; i += 1) pills.push(entry.key);
  }
  return pills;
}

// How sure Agentrail is that the steps belong together: one vertical capsule
// per step (capped at 12), colored proven, inferred, or ambiguous, then how
// many are proven.
function StepLinks({ journey }: { journey: Journey }) {
  if (journey.diagnostic)
    return (
      <span className="inline-flex items-center gap-1.5 text-xs leading-[17px] text-[var(--color-text-secondary)]">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-[var(--dot-neutral)]"
        />
        {copy.diagnostic}
      </span>
    );
  const pills = stepLinkPills(
    journey.verified,
    journey.inferred,
    journey.ambiguous,
  );
  return (
    <span className="inline-flex items-center gap-2.5 text-xs leading-[17px] whitespace-nowrap text-[var(--color-text-secondary)]">
      <span
        aria-hidden="true"
        data-slot="step-link-pills"
        className="inline-flex h-3.5 min-w-[52px] shrink-0 items-center gap-[2.5px]"
      >
        {pills.map((part, index) => (
          <span
            key={index}
            data-part={part}
            className={cn(
              'h-3.5 w-[3.5px] shrink-0 rounded-full',
              STEP_PILL_TONE[part],
            )}
          />
        ))}
      </span>
      {copy.provenOf(journey.verified, journey.steps)}
    </span>
  );
}

function JourneyTableLoading() {
  return (
    <>
      {[0, 1, 2, 3].map((row) => (
        <TableRow
          key={row}
          aria-hidden={row === 0 ? undefined : true}
          className="[&_td]:py-[14px]"
        >
          <TableCell>
            {row === 0 ? (
              <span role="status" className="sr-only">
                {copy.loading}
              </span>
            ) : null}
            <div aria-hidden="true" className="flex items-center gap-3">
              <Skeleton className="size-4 shrink-0" />
              <span className="flex flex-col gap-1.5">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-3 w-32" />
              </span>
            </div>
          </TableCell>
          <TableCell>
            <Skeleton aria-hidden="true" className="h-3 w-20" />
          </TableCell>
          <TableCell>
            <span aria-hidden="true" className="flex gap-2">
              <Skeleton className="size-4 rounded-sm" />
              <Skeleton className="size-4 rounded-sm" />
            </span>
          </TableCell>
          <TableCell>
            <Skeleton aria-hidden="true" className="h-3 w-8" />
          </TableCell>
          <TableCell>
            <Skeleton aria-hidden="true" className="h-3 w-20" />
          </TableCell>
          <TableCell>
            <Skeleton aria-hidden="true" className="h-3 w-16" />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}
