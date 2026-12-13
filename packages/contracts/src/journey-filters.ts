import { z } from 'zod';
import {
  canonicalDateTimeSchema,
  commaSeparatedChoices,
} from './auth-tenancy/common.js';
import { JOURNEY_SURFACES } from './journey-ingest.js';

/** Who a list asks for; with none named, every kind but `crawler`, which is asked for by name. */
export const JOURNEY_WHO_FILTERS = [
  'agent',
  'person',
  'unknown',
  'crawler',
] as const;
export const JOURNEY_IDENTITY_FILTERS = [
  'verified',
  'declared',
  'observed',
  'none',
] as const;
export const JOURNEY_EVIDENCE_FILTERS = [
  'all_proven',
  'has_inferred',
  'has_ambiguous',
] as const;

// A step count is stored as a Postgres integer; a larger bound is refused
// here rather than failing the comparison in SQL.
const stepCount = z.coerce.number().int().min(1).max(2_147_483_647);

export const journeyFilterQuerySchema = z
  .object({
    /** Diagnostic-only records are retained separately from ordinary activity. */
    activity: z.enum(['journeys', 'diagnostics']).optional(),
    q: z
      .string()
      .trim()
      .max(300)
      .regex(/^[^\u0000]*$/u)
      .optional(),
    who: commaSeparatedChoices(JOURNEY_WHO_FILTERS).optional(),
    identity: commaSeparatedChoices(JOURNEY_IDENTITY_FILTERS).optional(),
    surface: commaSeparatedChoices(JOURNEY_SURFACES).optional(),
    evidence: commaSeparatedChoices(JOURNEY_EVIDENCE_FILTERS).optional(),
    from: canonicalDateTimeSchema.optional(),
    to: canonicalDateTimeSchema.optional(),
    /** Journeys with at least, and at most, this many steps. */
    minSteps: stepCount.optional(),
    maxSteps: stepCount.optional(),
    /** Journeys whose first to last step took at least this many seconds. */
    minDuration: z.coerce.number().int().min(1).optional(),
  })
  .strict()
  .refine(
    (query) =>
      query.from === undefined ||
      query.to === undefined ||
      Date.parse(query.from) < Date.parse(query.to),
    {
      message: 'The start of the date range must precede its end.',
      path: ['to'],
    },
  )
  .refine(
    (query) =>
      query.minSteps === undefined ||
      query.maxSteps === undefined ||
      query.minSteps <= query.maxSteps,
    {
      message: 'The fewest steps cannot be more than the most steps.',
      path: ['maxSteps'],
    },
  );
export type JourneyFilterQuery = z.infer<typeof journeyFilterQuerySchema>;

/** Canonical set order for URL/cache/cursor identity, including duplicate choices. */
function choices<T extends string>(
  value: string | undefined,
  values: readonly T[],
): T[] {
  const selected = new Set(value?.split(',') ?? []);
  return values.filter((item) => selected.has(item));
}
export function normalizeJourneyFilters(query: JourneyFilterQuery) {
  return {
    activity: query.activity ?? 'journeys',
    q: query.q?.trim().toLowerCase() ?? '',
    who: choices(query.who, JOURNEY_WHO_FILTERS),
    identity: choices(query.identity, JOURNEY_IDENTITY_FILTERS),
    surfaces: choices(query.surface, JOURNEY_SURFACES),
    evidence: choices(query.evidence, JOURNEY_EVIDENCE_FILTERS),
    from: query.from === undefined ? null : new Date(query.from).toISOString(),
    to: query.to === undefined ? null : new Date(query.to).toISOString(),
    minSteps: query.minSteps ?? null,
    maxSteps: query.maxSteps ?? null,
    minDuration: query.minDuration ?? null,
  };
}
export type NormalizedJourneyFilters = ReturnType<
  typeof normalizeJourneyFilters
>;
