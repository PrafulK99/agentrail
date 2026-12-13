import type { z } from 'zod';
import {
  JOURNEY_WHO_FILTERS,
  JOURNEY_IDENTITY_FILTERS,
  JOURNEY_EVIDENCE_FILTERS,
  journeyFilterQuerySchema,
  normalizeJourneyFilters,
  type JourneyFilterQuery,
  type NormalizedJourneyFilters,
} from '@agentrail/contracts';
import { JOURNEY_SURFACES } from '@agentrail/contracts';

export const WHO_FILTERS = JOURNEY_WHO_FILTERS;
export const IDENTITY_FILTERS = JOURNEY_IDENTITY_FILTERS;
export const EVIDENCE_FILTERS = JOURNEY_EVIDENCE_FILTERS;
export const FILTER_SURFACES = JOURNEY_SURFACES;
export type WhoFilter = (typeof WHO_FILTERS)[number];
export type IdentityFilter = (typeof IDENTITY_FILTERS)[number];

// A span ending today, counted in whole UTC days back from today's start,
// so the query (and its cache entry) stays the same all day.
export const JOURNEY_RANGES = ['today', '7d', '30d', '90d'] as const;
export type JourneyRange = (typeof JOURNEY_RANGES)[number];
const RANGE_DAYS: Record<JourneyRange, number> = {
  today: 0,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};
export const STEP_CHOICES = [2, 5, 10, 25] as const;
// Seconds from a journey's first step to its last.
export const DURATION_CHOICES = [10, 60, 300, 1800] as const;
export const JOURNEY_PAGE_SIZES = [25, 50, 100] as const;
export type JourneyPageSize = (typeof JOURNEY_PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: JourneyPageSize = 25;

// `from` and `to` are a custom range's; a chosen `range` replaces them.
export type JourneyListFilters = NormalizedJourneyFilters & {
  range: JourneyRange | null;
};
export const EMPTY_FILTERS: JourneyListFilters = {
  ...normalizeJourneyFilters({}),
  range: null,
};
// Opening Journeys, and clearing its filters, starts on Agents. All stays
// choosable; the page records it as `who=all` so a bare address is not All.
export const DEFAULT_FILTERS: JourneyListFilters = {
  ...EMPTY_FILTERS,
  who: ['agent'],
};
const EXPLICIT_ALL = 'all';

const shape = journeyFilterQuerySchema.shape;
function valid<T>(schema: z.ZodType<T>, value: string | null) {
  const parsed = schema.safeParse(value ?? undefined);
  return parsed.success ? parsed.data : undefined;
}

export function readJourneyFilters(
  params: URLSearchParams,
): JourneyListFilters {
  const range =
    JOURNEY_RANGES.find((choice) => choice === params.get('range')) ?? null;
  const who = params.get('who');
  const filters = normalizeJourneyFilters({
    activity: valid(shape.activity, params.get('activity')),
    q: params.get('q') ?? '',
    who: who === EXPLICIT_ALL ? undefined : (who ?? undefined),
    identity: params.get('identity') ?? undefined,
    surface: params.get('surface') ?? undefined,
    evidence: params.get('evidence') ?? undefined,
    ...(range === null
      ? {
          from: valid(shape.from, params.get('from')),
          to: valid(shape.to, params.get('to')),
        }
      : {}),
    minSteps: valid(shape.minSteps, params.get('minSteps')),
    maxSteps: valid(shape.maxSteps, params.get('maxSteps')),
    minDuration: valid(shape.minDuration, params.get('minDuration')),
  });
  const read = { ...filters, q: params.get('q') ?? '', range };
  if (who === EXPLICIT_ALL || who !== null || !untouched(read)) return read;
  return { ...read, who: ['agent'] };
}

function untouched(filters: JourneyListFilters) {
  return (
    filters.activity === 'journeys' &&
    filters.who.length === 0 &&
    filters.identity.length === 0 &&
    filters.surfaces.length === 0 &&
    filters.evidence.length === 0 &&
    filters.q === '' &&
    filters.range === null &&
    filters.from === null &&
    filters.to === null &&
    filters.minSteps === null &&
    filters.maxSteps === null &&
    filters.minDuration === null
  );
}

const number = (value: number | null) =>
  value === null ? undefined : String(value);

// The filters as the list's address keeps them, a range by its name.
export function journeyFilterParams(filters: JourneyListFilters) {
  return {
    activity:
      filters.activity === 'diagnostics' ? ('diagnostics' as const) : undefined,
    q: filters.q.trim() || undefined,
    who: whoParam(filters),
    identity: filters.identity.length ? filters.identity.join(',') : undefined,
    surface: filters.surfaces.length ? filters.surfaces.join(',') : undefined,
    evidence: filters.evidence.length ? filters.evidence.join(',') : undefined,
    range: filters.range ?? undefined,
    from: filters.range === null ? (filters.from ?? undefined) : undefined,
    to: filters.range === null ? (filters.to ?? undefined) : undefined,
    minSteps: number(filters.minSteps),
    maxSteps: number(filters.maxSteps),
    minDuration: number(filters.minDuration),
  };
}

export function hasJourneyFilters(filters: JourneyListFilters) {
  const params = journeyFilterParams(filters);
  const baseline = journeyFilterParams(DEFAULT_FILTERS);
  return (Object.keys(params) as (keyof typeof params)[]).some(
    (key) => params[key] !== baseline[key],
  );
}

function whoParam(filters: JourneyListFilters) {
  if (filters.who.length > 0) return filters.who.join(',');
  // All names nobody. Diagnostics and Uncertain links also name nobody, and
  // their other fields keep them apart from the Agents default.
  if (filters.activity === 'journeys' && filters.evidence.length === 0) {
    return EXPLICIT_ALL;
  }
  return undefined;
}

// The filters as the API takes them, a range from its first day's start.
export function journeyListQuery(
  filters: JourneyListFilters,
  today: Date,
): JourneyFilterQuery {
  const params = journeyFilterParams(filters);
  return {
    activity: params.activity,
    q: params.q,
    who: params.who === EXPLICIT_ALL ? undefined : params.who,
    identity: params.identity,
    surface: params.surface,
    evidence: params.evidence,
    from:
      filters.range === null ? params.from : rangeStart(filters.range, today),
    to: params.to,
    minSteps: filters.minSteps ?? undefined,
    maxSteps: filters.maxSteps ?? undefined,
    minDuration: filters.minDuration ?? undefined,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function rangeStart(range: JourneyRange, today: Date) {
  return new Date(
    Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() - RANGE_DAYS[range],
    ),
  ).toISOString();
}

// A custom range is picked as whole UTC days with its last day included;
// the API's `to` is exclusive, so it is the start of the day after.
export function dayStart(day: string) {
  return new Date(`${day}T00:00:00.000Z`).toISOString();
}
export function dayAfter(day: string) {
  return new Date(Date.parse(dayStart(day)) + DAY_MS).toISOString();
}
export function lastDayOf(to: string) {
  return new Date(Date.parse(to) - DAY_MS).toISOString().slice(0, 10);
}

export function readPage(params: URLSearchParams) {
  const page = Number(params.get('page'));
  return Number.isInteger(page) && page > 1 ? page : 1;
}

export function pageSizeOf(rows: number): JourneyPageSize {
  return (
    JOURNEY_PAGE_SIZES.find((choice) => choice === rows) ?? DEFAULT_PAGE_SIZE
  );
}

export function readPageSize(params: URLSearchParams) {
  return pageSizeOf(Number(params.get('pageSize')));
}
