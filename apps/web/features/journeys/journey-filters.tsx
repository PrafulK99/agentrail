'use client';

import { useState, type ReactNode } from 'react';
import { journeyFilterQuerySchema } from '@agentrail/contracts';
import { z } from 'zod';
import { ListFilter } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@agentrail/ui/components/sheet';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { aboutLabel } from '../../copy/tooltips';
import { useDebouncedSearch } from '../../lib/url-state';
import { journeysCopy as copy } from './copy';
import {
  DURATION_CHOICES,
  DEFAULT_FILTERS,
  EVIDENCE_FILTERS,
  FILTER_SURFACES,
  IDENTITY_FILTERS,
  JOURNEY_RANGES,
  STEP_CHOICES,
  WHO_FILTERS,
  dayAfter,
  dayStart,
  lastDayOf,
  type IdentityFilter,
  type JourneyListFilters,
  type JourneyRange,
  type WhoFilter,
} from './filters';
import { SurfaceGlyph } from './parts';

const WHO_LABEL: Record<WhoFilter, string> = {
  agent: copy.agents,
  person: copy.people,
  unknown: copy.unidentified,
  crawler: copy.crawlers,
};

const IDENTITY_LABEL: Record<IdentityFilter, string> = {
  verified: copy.basis('verified'),
  declared: copy.basis('declared'),
  observed: copy.basis('observed'),
  none: copy.notIdentified,
};

// A filter that narrows the list is outlined, so a glance shows which do.
type Update = (changes: Partial<JourneyListFilters>) => void;

export function JourneyToolbar({
  filters,
  total,
  counting,
  onUpdate,
}: {
  filters: JourneyListFilters;
  /** Null until a page has been read. */
  total: number | null;
  counting: boolean;
  onUpdate: Update;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useDebouncedSearch(filters.q, (value) => {
    onUpdate({ q: value });
  });
  return (
    <div data-tour="filter" className="flex flex-wrap items-center gap-3">
      {counting ? <Skeleton aria-hidden="true" className="h-4 w-24" /> : null}
      {!counting && total !== null ? (
        <p className="text-sm text-[var(--color-text-secondary)] tabular-nums">
          {copy.total(total, filters.activity)}
        </p>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        <Input
          type="search"
          controlSize="compact"
          name="journey-search"
          autoComplete="off"
          maxLength={300}
          value={draft}
          aria-label={copy.search}
          placeholder={copy.search}
          onChange={(event) => setDraft(event.target.value)}
          className="w-80 max-w-full"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={copy.filter}
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <ListFilter aria-hidden="true" />
          {copy.filter}
        </Button>
      </div>
      <FilterDrawer
        open={open}
        filters={filters}
        onOpenChange={setOpen}
        onUpdate={onUpdate}
      />
    </div>
  );
}

function FilterDrawer({
  open,
  filters,
  onOpenChange,
  onUpdate,
}: {
  open: boolean;
  filters: JourneyListFilters;
  onOpenChange: (open: boolean) => void;
  onUpdate: Update;
}) {
  // The drawer edits a copy. Show results is the read; closing drops the copy.
  const [seenOpen, setSeenOpen] = useState(open);
  const [draft, setDraft] = useState(filters);
  const [from, setFrom] = useState(() => customDays(filters).from ?? '');
  const [to, setTo] = useState(() => customDays(filters).to ?? '');
  const [minSteps, setMinSteps] = useState(() => stepField(filters.minSteps));
  const [maxSteps, setMaxSteps] = useState(() => stepField(filters.maxSteps));
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open)
      applySeed(filters, setDraft, setFrom, setTo, setMinSteps, setMaxSteps);
  }
  const view = viewOf(draft);
  const dateInvalid = invalidSpan(from, to);
  const stepsParsed = stepsFormSchema.safeParse({
    min: minSteps,
    max: maxSteps,
  });
  const stepsError = stepsParsed.success
    ? undefined
    : stepsParsed.error.issues[0]?.message;

  function revise(changes: Partial<JourneyListFilters>) {
    setDraft((current) => ({ ...current, ...changes }));
  }

  function chooseView(value: string) {
    const change = viewChange(draft, value);
    if (change) revise(change);
  }

  function chooseRange(range: JourneyRange | null) {
    setFrom('');
    setTo('');
    revise({ range, from: null, to: null });
  }

  function commit() {
    if (dateInvalid || !stepsParsed.success) return;
    onUpdate(
      committed(draft, filters.q, {
        from,
        to,
        minSteps: stepsParsed.data.min ?? null,
        maxSteps: stepsParsed.data.max ?? null,
      }),
    );
    onOpenChange(false);
  }

  function reset() {
    setDraft({ ...DEFAULT_FILTERS, q: filters.q });
    setFrom('');
    setTo('');
    setMinSteps('');
    setMaxSteps('');
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{copy.filtersTitle}</SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-6">
          <DrawerSection title={copy.quickViews}>
            {(
              [
                ['agents', copy.agentJourneys],
                ['all', copy.allJourneys],
                ['crawlers', copy.crawlerJourneys],
                ['uncertain', copy.uncertainLinks],
                ['diagnostics', copy.diagnostics],
              ] as const
            ).map(([value, label]) => (
              <FilterChip
                key={value}
                pressed={view === value}
                onPressedChange={() => chooseView(value)}
              >
                {label}
              </FilterChip>
            ))}
          </DrawerSection>
          <TimeFields
            from={from}
            to={to}
            range={draft.range}
            invalid={dateInvalid}
            onRange={chooseRange}
            onFrom={setFrom}
            onTo={setTo}
          />
          <StepFields
            min={minSteps}
            max={maxSteps}
            error={stepsError}
            onMin={setMinSteps}
            onMax={setMaxSteps}
          />
          <FacetFields draft={draft} onChange={revise} />
        </SheetBody>
        <SheetFooter>
          <Button type="button" variant="outline" onClick={reset}>
            {copy.resetFilters}
          </Button>
          <Button
            type="button"
            disabled={dateInvalid || stepsError !== undefined}
            onClick={commit}
          >
            {copy.showResults}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function applySeed(
  filters: JourneyListFilters,
  setDraft: (filters: JourneyListFilters) => void,
  setFrom: (value: string) => void,
  setTo: (value: string) => void,
  setMinSteps: (value: string) => void,
  setMaxSteps: (value: string) => void,
) {
  const days = customDays(filters);
  setDraft(filters);
  setFrom(days.from ?? '');
  setTo(days.to ?? '');
  setMinSteps(stepField(filters.minSteps));
  setMaxSteps(stepField(filters.maxSteps));
}

function stepField(value: number | null) {
  return value === null ? '' : String(value);
}

function invalidSpan(from: string, to: string) {
  return from !== '' && to !== '' && from > to;
}

function TimeFields({
  from,
  to,
  range,
  invalid,
  onRange,
  onFrom,
  onTo,
}: {
  from: string;
  to: string;
  range: JourneyRange | null;
  invalid: boolean;
  onRange: (range: JourneyRange | null) => void;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
}) {
  const open = from === '' && to === '';
  return (
    <DrawerSection title={copy.dateFilter}>
      <FilterChip
        pressed={open && range === null}
        onPressedChange={() => onRange(null)}
      >
        {copy.anyTime}
      </FilterChip>
      {JOURNEY_RANGES.map((choice) => (
        <FilterChip
          key={choice}
          pressed={open && range === choice}
          onPressedChange={() => onRange(choice)}
        >
          {copy.rangeLabel(choice)}
        </FilterChip>
      ))}
      <div className="grid w-full grid-cols-2 gap-3 pt-2">
        <LabeledInput label={`${copy.fromDay} · UTC`}>
          <Input
            type="date"
            value={from}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'journey-date-error' : undefined}
            onChange={(event) => onFrom(event.target.value)}
          />
        </LabeledInput>
        <LabeledInput label={`${copy.toDay} · UTC`}>
          <Input
            type="date"
            value={to}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'journey-date-error' : undefined}
            onChange={(event) => onTo(event.target.value)}
          />
        </LabeledInput>
      </div>
      {invalid ? (
        <p
          id="journey-date-error"
          role="alert"
          className="w-full text-xs text-destructive"
        >
          {copy.dateRangeError}
        </p>
      ) : null}
    </DrawerSection>
  );
}

function StepFields({
  min,
  max,
  error,
  onMin,
  onMax,
}: {
  min: string;
  max: string;
  error: string | undefined;
  onMin: (value: string) => void;
  onMax: (value: string) => void;
}) {
  return (
    <DrawerSection title={copy.stepsFilter}>
      <FilterChip
        pressed={min === '' && max === ''}
        onPressedChange={() => {
          onMin('');
          onMax('');
        }}
      >
        {copy.anySteps}
      </FilterChip>
      {STEP_CHOICES.map((count) => (
        <FilterChip
          key={count}
          pressed={min === String(count) && max === ''}
          onPressedChange={() => {
            onMin(String(count));
            onMax('');
          }}
        >
          {copy.atLeastSteps(count)}
        </FilterChip>
      ))}
      <div className="grid w-full grid-cols-2 gap-3 pt-2">
        <LabeledInput label={copy.fewestSteps}>
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={min}
            aria-invalid={error !== undefined}
            aria-describedby={error ? 'journey-steps-error' : undefined}
            onChange={(event) => onMin(event.target.value)}
          />
        </LabeledInput>
        <LabeledInput label={copy.mostSteps}>
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={max}
            aria-invalid={error !== undefined}
            aria-describedby={error ? 'journey-steps-error' : undefined}
            onChange={(event) => onMax(event.target.value)}
          />
        </LabeledInput>
      </div>
      {error ? (
        <p
          id="journey-steps-error"
          role="alert"
          className="w-full text-xs text-destructive"
        >
          {error}
        </p>
      ) : null}
    </DrawerSection>
  );
}

function FacetFields({
  draft,
  onChange,
}: {
  draft: JourneyListFilters;
  onChange: (changes: Partial<JourneyListFilters>) => void;
}) {
  return (
    <>
      <DrawerSection title={copy.whoFilter} tip={copy.crawlersHint}>
        {WHO_FILTERS.map((who) => (
          <FilterChip
            key={who}
            pressed={draft.who.includes(who)}
            onPressedChange={() => onChange({ who: toggle(draft.who, who) })}
          >
            {WHO_LABEL[who]}
          </FilterChip>
        ))}
      </DrawerSection>
      <DrawerSection title={copy.identityFilter}>
        {IDENTITY_FILTERS.map((identity) => (
          <FilterChip
            key={identity}
            pressed={draft.identity.includes(identity)}
            onPressedChange={() =>
              onChange({ identity: toggle(draft.identity, identity) })
            }
          >
            {IDENTITY_LABEL[identity]}
          </FilterChip>
        ))}
      </DrawerSection>
      <DrawerSection title={copy.touchedFilter}>
        {FILTER_SURFACES.map((surface) => (
          <FilterChip
            key={surface}
            pressed={draft.surfaces.includes(surface)}
            onPressedChange={() =>
              onChange({ surfaces: toggle(draft.surfaces, surface) })
            }
          >
            <SurfaceGlyph surface={surface} />
            {copy.surfaceLabel(surface)}
          </FilterChip>
        ))}
      </DrawerSection>
      <DrawerSection title={copy.evidenceFilter}>
        {EVIDENCE_FILTERS.map((evidence) => (
          <FilterChip
            key={evidence}
            pressed={draft.evidence.includes(evidence)}
            onPressedChange={() =>
              onChange({ evidence: toggle(draft.evidence, evidence) })
            }
          >
            {copy.evidenceFilterLabel(evidence)}
          </FilterChip>
        ))}
      </DrawerSection>
      <DrawerSection title={copy.durationFilter}>
        {DURATION_CHOICES.map((seconds) => (
          <FilterChip
            key={seconds}
            pressed={draft.minDuration === seconds}
            onPressedChange={() =>
              onChange({
                minDuration: draft.minDuration === seconds ? null : seconds,
              })
            }
          >
            {copy.longerThan(seconds)}
          </FilterChip>
        ))}
      </DrawerSection>
    </>
  );
}

function viewChange(
  draft: JourneyListFilters,
  value: string,
): Partial<JourneyListFilters> | null {
  if (value === 'all') return { activity: 'journeys', who: [], evidence: [] };
  if (value === 'agents')
    return { activity: 'journeys', who: ['agent'], evidence: [] };
  if (value === 'crawlers')
    return { activity: 'journeys', who: ['crawler'], evidence: [] };
  if (value === 'uncertain')
    return {
      activity: 'journeys',
      who: draft.who.filter((kind) => kind !== 'crawler'),
      evidence: ['has_inferred', 'has_ambiguous'],
    };
  if (value === 'diagnostics')
    return { activity: 'diagnostics', who: [], evidence: [] };
  return null;
}

function committed(
  draft: JourneyListFilters,
  query: string,
  fields: {
    from: string;
    to: string;
    minSteps: number | null;
    maxSteps: number | null;
  },
): JourneyListFilters {
  const custom = fields.from !== '' || fields.to !== '';
  return {
    ...draft,
    q: query,
    range: custom ? null : draft.range,
    from: !custom || fields.from === '' ? null : dayStart(fields.from),
    to: !custom || fields.to === '' ? null : dayAfter(fields.to),
    minSteps: fields.minSteps,
    maxSteps: fields.maxSteps,
  };
}

function viewOf(filters: JourneyListFilters) {
  const uncertain =
    filters.evidence.length === 2 &&
    filters.evidence.includes('has_inferred') &&
    filters.evidence.includes('has_ambiguous');
  const agents = filters.who.length === 1 && filters.who[0] === 'agent';
  const crawlers = filters.who.length === 1 && filters.who[0] === 'crawler';
  const all = filters.who.length === 0 && filters.evidence.length === 0;
  if (filters.activity === 'diagnostics') return 'diagnostics';
  if (uncertain) return 'uncertain';
  if (agents && filters.evidence.length === 0) return 'agents';
  if (crawlers && filters.evidence.length === 0) return 'crawlers';
  if (all) return 'all';
  return '';
}

function DrawerSection({
  title,
  tip,
  children,
}: {
  title: string;
  tip?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="flex items-center gap-1 text-[13px] font-semibold">
        {title}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(title)}>{tip}</InfoTip>
        )}
      </h3>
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

function customDays(filters: JourneyListFilters) {
  return {
    from: filters.from === null ? null : filters.from.slice(0, 10),
    to: filters.to === null ? null : lastDayOf(filters.to),
  };
}

const stepBoundSchema = z
  .string()
  .trim()
  .transform((value, context) => {
    const parsed = journeyFilterQuerySchema.shape.minSteps.safeParse(
      value === '' ? undefined : value,
    );
    if (!parsed.success) {
      context.addIssue({ code: 'custom', message: copy.stepsWholeError });
      return z.NEVER;
    }
    return parsed.data;
  });

const stepsFormSchema = z
  .object({ min: stepBoundSchema, max: stepBoundSchema })
  .refine(
    ({ min, max }) => min === undefined || max === undefined || min <= max,
    { path: ['max'], message: copy.stepsRangeError },
  );

function LabeledInput({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}
