import { z } from 'zod';

import { CLOCK_SOURCES, type ClockSource } from './event.js';

/**
 * What one linking run produces and a journey's detail stores: every link it
 * made, the journeys, their partial order, and what each rule did. A data
 * shape shared by the linker and readers of stored journeys.
 */

const JOURNEY_ID_PREFIX = 'journey:';

/** A journey's id: its anchor event's, so moving the anchor replaces it. */
export const journeyIdOf = (anchorEventId: string): string =>
  `${JOURNEY_ID_PREFIX}${anchorEventId}`;

/** The event a journey's id names; an event's own id may hold colons. */
export function anchorEventOf(journeyId: string): string | undefined {
  return journeyId.startsWith(JOURNEY_ID_PREFIX)
    ? journeyId.slice(JOURNEY_ID_PREFIX.length)
    : undefined;
}

/** The proof rules: each joins two events on a value both carry. */
export const RULE_NAMES = [
  'session',
  'trace',
  'trace_link',
  'marker',
  'registration',
] as const;
export type RuleName = (typeof RULE_NAMES)[number];

/** A proof rule, or an engine's inferred decision to join two components. */
export type LinkRule = RuleName | 'inferred';

/**
 * `active` joins its two events into one journey. `directional` orders them
 * and never joins them. `downgraded` failed a bound; it is reported with its
 * reason and does neither.
 */
export type LinkStatus = 'active' | 'directional' | 'downgraded';

export interface LinkCheck {
  readonly name: string;
  readonly passed: boolean;
}

interface LinkBase {
  /** Content-anchored: the same link in a re-run keeps its id. */
  readonly id: string;
  /** The cause, or the earlier event when the rule carries no direction. */
  readonly from: string;
  readonly to: string;
  /** Whether `from` caused `to`, which overrides their timestamps. */
  readonly causal: boolean;
  /** The value the rule matched: a session id, a span id, a marker. */
  readonly identifier: string;
  readonly checks: readonly LinkCheck[];
  readonly status: LinkStatus;
  readonly reason: string | null;
  /** A per-link marker's index: which link of a response was followed. */
  readonly lane: number | null;
}

export interface ProofLink extends LinkBase {
  readonly rule: RuleName;
  readonly p: null;
  readonly evidence: null;
}

export interface InferredLink extends LinkBase {
  readonly rule: 'inferred';
  /** The engine's calibrated evidence that its two components are one journey. */
  readonly p: number;
  readonly evidence: readonly {
    readonly name: string;
    readonly value: number;
    readonly contribution: number;
  }[];
}

export type Link = ProofLink | InferredLink;

export interface Anchor {
  readonly eventId: string;
  /** A verified principal's step, or the earliest when none names one. */
  readonly basis: 'principal' | 'earliest';
}

export interface JourneyEvent {
  readonly eventId: string;
  /** `proven` when every link on its path from the anchor is a proof. */
  readonly state: 'proven' | 'inferred' | 'ambiguous';
  /** How sure its placement is, along its path from the anchor. */
  readonly p: number;
  /** The link that placed it: the last on its path; none for the anchor. */
  readonly via: string | null;
}

export interface OrderEdge {
  readonly from: string;
  readonly to: string;
  /** A causal link, or times that differ by more than the clocks' bounds. */
  readonly basis: 'causal' | 'time';
}

export interface Journey {
  /** Named by its anchor event, so a re-link that changes nothing keeps it. */
  readonly id: string;
  readonly anchor: Anchor;
  readonly events: readonly JourneyEvent[];
  /** A partial order: events in one layer are concurrent. */
  readonly order: {
    readonly layers: readonly (readonly string[])[];
    readonly edges: readonly OrderEdge[];
  };
}

export interface Ambiguity {
  readonly eventId: string;
  /** Journeys the event could belong to, none decided. */
  readonly candidates: readonly string[];
  readonly reason: string;
}

export interface ClockOffset {
  readonly instance: string;
  /** Subtract from the instance's times to put them on the reference clock. */
  readonly offsetMs: number;
  readonly reference: string;
  readonly basis:
    | 'reference'
    | 'consistent'
    | 'containment'
    | 'conflicting'
    | 'underdetermined';
}

export interface RuleQuality {
  readonly rule: RuleName;
  readonly version: number;
  readonly active: number;
  readonly directional: number;
  readonly downgraded: Readonly<Record<string, number>>;
}

/** An inferring engine's own settings for its address-only layer. */
export interface StreamSettings {
  readonly gapMs: number;
  readonly quietMs: number;
  readonly p: number;
}

/** The thresholds a run linked with, stored on the run so its output traces to them. */
export interface LinkageConfig {
  readonly trace: {
    readonly maxSteps: number;
    readonly maxDurationMs: number;
  };
  readonly marker: {
    readonly maxJourneyGapMs: number;
  };
  readonly clockSkewMs: Readonly<Record<ClockSource, number>>;
  readonly falsePositiveRate: Readonly<Record<RuleName, number>>;
  /** Null where no address-only layer runs. */
  readonly stream: StreamSettings | null;
}

export interface Linkage {
  readonly run: {
    readonly tenant: string;
    readonly config: LinkageConfig;
    readonly eventCount: number;
    readonly windowStart: number;
    readonly windowEnd: number;
  };
  readonly links: readonly Link[];
  readonly journeys: readonly Journey[];
  /** What an inferring layer did; null where none ran. */
  readonly inference: {
    readonly model: string;
    readonly candidates: number;
    readonly joined: number;
    readonly ambiguous: number;
  } | null;
  readonly ambiguities: readonly Ambiguity[];
  readonly quality: {
    readonly rules: readonly RuleQuality[];
    /** Seen markers that do not decode. */
    readonly invalidMarkers: number;
    /** Seen markers whose serving step is not in the window. */
    readonly unmatchedMarkers: number;
    /** Parents named by a step and not in the window. */
    readonly missingParents: number;
    /** Causal links that contradicted each other and were left out of the order. */
    readonly causalCycles: number;
    readonly clockOffsets: readonly ClockOffset[];
  };
}

/*
 * The same shapes as schemas, for whatever reads them back across a process
 * or out of storage. Each is typed against its interface, so a field the
 * interface gains and the schema lacks fails to compile; each object is
 * strict, so a field the data carries and the schema lacks fails when read.
 */

const id = z.string().min(1);

const linkCheckSchema = z
  .object({ name: z.string(), passed: z.boolean() })
  .strict();

const linkBase = {
  id,
  from: id,
  to: id,
  causal: z.boolean(),
  identifier: z.string(),
  checks: z.array(linkCheckSchema),
  status: z.enum(['active', 'directional', 'downgraded']),
  reason: z.string().nullable(),
  lane: z.number().nullable(),
};

export const linkSchema: z.ZodType<Link> = z.discriminatedUnion('rule', [
  z
    .object({
      ...linkBase,
      rule: z.enum(RULE_NAMES),
      p: z.null(),
      evidence: z.null(),
    })
    .strict(),
  z
    .object({
      ...linkBase,
      rule: z.literal('inferred'),
      p: z.number(),
      evidence: z.array(
        z
          .object({
            name: z.string(),
            value: z.number(),
            contribution: z.number(),
          })
          .strict(),
      ),
    })
    .strict(),
]);

export const journeySchema: z.ZodType<Journey> = z
  .object({
    id,
    anchor: z
      .object({ eventId: id, basis: z.enum(['principal', 'earliest']) })
      .strict(),
    events: z.array(
      z
        .object({
          eventId: id,
          state: z.enum(['proven', 'inferred', 'ambiguous']),
          p: z.number(),
          via: id.nullable(),
        })
        .strict(),
    ),
    order: z
      .object({
        layers: z.array(z.array(id)),
        edges: z.array(
          z
            .object({ from: id, to: id, basis: z.enum(['causal', 'time']) })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict();

export const ambiguitySchema: z.ZodType<Ambiguity> = z
  .object({ eventId: id, candidates: z.array(id), reason: z.string() })
  .strict();

export const clockOffsetSchema: z.ZodType<ClockOffset> = z
  .object({
    instance: z.string(),
    offsetMs: z.number(),
    reference: z.string(),
    basis: z.enum([
      'reference',
      'consistent',
      'containment',
      'conflicting',
      'underdetermined',
    ]),
  })
  .strict();

export const linkageConfigSchema: z.ZodType<LinkageConfig> = z
  .object({
    trace: z
      .object({ maxSteps: z.number(), maxDurationMs: z.number() })
      .strict(),
    marker: z.object({ maxJourneyGapMs: z.number() }).strict(),
    clockSkewMs: z.record(z.enum(CLOCK_SOURCES), z.number()),
    falsePositiveRate: z.record(z.enum(RULE_NAMES), z.number()),
    stream: z
      .object({ gapMs: z.number(), quietMs: z.number(), p: z.number() })
      .strict()
      .nullable(),
  })
  .strict();

export const linkageSchema: z.ZodType<Linkage> = z
  .object({
    run: z
      .object({
        tenant: id,
        config: linkageConfigSchema,
        eventCount: z.number(),
        windowStart: z.number(),
        windowEnd: z.number(),
      })
      .strict(),
    links: z.array(linkSchema),
    journeys: z.array(journeySchema),
    inference: z
      .object({
        model: z.string(),
        candidates: z.number(),
        joined: z.number(),
        ambiguous: z.number(),
      })
      .strict()
      .nullable(),
    ambiguities: z.array(ambiguitySchema),
    quality: z
      .object({
        rules: z.array(
          z
            .object({
              rule: z.enum(RULE_NAMES),
              version: z.number(),
              active: z.number(),
              directional: z.number(),
              downgraded: z.record(z.string(), z.number()),
            })
            .strict(),
        ),
        invalidMarkers: z.number(),
        unmatchedMarkers: z.number(),
        missingParents: z.number(),
        causalCycles: z.number(),
        clockOffsets: z.array(clockOffsetSchema),
      })
      .strict(),
  })
  .strict();

/**
 * The identifier an engine's nested-call links carry: an untraced call
 * joined to the request it ran inside. Stored on the link, so every reader
 * labels such a link by it.
 */
export const NESTED_CALL = 'nested_call';

/** Whether a stored link is a nested call's: inferred, by no model. */
export function isNestedCall(link: {
  readonly rule: string;
  readonly identifier: string;
}): boolean {
  return link.rule === 'inferred' && link.identifier === NESTED_CALL;
}
