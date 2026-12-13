import type {
  JourneyMemberState,
  JourneyRevisionKind,
  JourneySurface,
} from '@agentrail/db';
import { joinKeysOf } from '@agentrail/journey-linker';
import {
  SURFACES,
  ambiguitySchema,
  clockOffsetSchema,
  journeySchema,
  linkSchema,
  type Linkage,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import {
  JOURNEY_HARNESS_RULES,
  journeyModelSchema,
  JOURNEY_HARNESS_STATES,
  JOURNEY_OPERATOR_VIA,
  JOURNEY_STEP_DRIVERS,
  JOURNEY_WIRE_STATES,
  JOURNEY_STEP_DRIVER_RULES,
  type JourneyStepDriver,
  type JourneyStepDriverRule,
} from '@agentrail/contracts';
import { z } from 'zod';
import { telemetryProjectionSchema } from './telemetry-projection.js';

/**
 * What a run stores of the linker's output, built from it without a
 * database: each journey's row and members, how the run changed the journeys
 * before it, and what arrived from each surface. Pure, so each is tested on
 * its own.
 */

/** A step's driver as a journey's detail stores it. */
export const storedDriverSchema = z
  .object({
    eventId: z.string().min(1),
    kind: z.enum(JOURNEY_STEP_DRIVERS),
    rule: z.enum(JOURNEY_STEP_DRIVER_RULES),
    /**
     * The driver model's probability, where one scored the step. Absent from
     * a driver the API before the model stored, which reads as none.
     */
    p: z.number().min(0).max(1).nullable().optional(),
  })
  .strict();

/**
 * What a journey's steps showed of who built its agent, and what it says of
 * itself beside that ("Who built this agent"). `declared` is null where it
 * names no known agent; `agrees` is null where its behaviour named nothing to
 * compare with. Written by `behaviour.ts`.
 */
export const storedBehaviourSchema = z
  .object({
    harness: z
      .object({
        name: z.string().min(1),
        rule: z.enum(JOURNEY_HARNESS_RULES),
        evidenceEventIds: z.array(z.string().min(1)),
      })
      .strict()
      .nullable(),
    model: z
      .object({
        name: z.string().min(1),
        p: z.number().min(0).max(1),
        flowKey: z.string().min(1),
      })
      .strict()
      .nullable(),
    declared: z
      .object({
        name: z.string().min(1),
        /** A check named it: an OAuth client's id or a verified signature. */
        verified: z.boolean(),
        agrees: z.boolean().nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type StoredBehaviour = z.infer<typeof storedBehaviourSchema>;

/**
 * Who a journey is beyond its row's columns (`identity.ts`): who runs the
 * agent, and the harness with its state, every name it showed or said and
 * its versions. A key of its own beside `behaviour`, which keeps the shape
 * an older API reads, so a rollback recovers with `detail - 'identity'`. Read
 * loosely, unlike the rest of the detail: a field a later API adds here is
 * left alone, never refused, so rolling back past that API leaves its
 * journeys readable; the view takes only the fields it knows.
 */
export const storedIdentitySchema = z.looseObject({
  model: journeyModelSchema.optional(),
  operator: z
    .looseObject({
      name: z.string().min(1).nullable(),
      via: z.enum(JOURNEY_OPERATOR_VIA),
      category: z.string().min(1).nullable(),
    })
    .nullable(),
  harness: z
    .looseObject({
      state: z.enum(JOURNEY_HARNESS_STATES),
      name: z.string().min(1).nullable(),
      names: z.array(z.string().min(1)).min(1),
      basis: z.enum(['verified', 'observed', 'declared']),
      versions: z.array(z.string().min(1)),
      /** Absent from a journey linked before the wire reading was kept. */
      wire: z.enum(['matched', 'no_match', 'not_read']).optional(),
      row: z
        .looseObject({
          name: z.string().min(1),
          measuredOn: z.string().min(1),
        })
        .nullable()
        .optional(),
      alsoDeclared: z.boolean().optional(),
    })
    .nullable(),
  /**
   * Why the wire rows named its harness or named none (`identity.ts`), kept
   * whether or not a harness was named; null for a journey with no MCP
   * `POST`, absent from one linked before it was kept.
   */
  wireReading: z
    .looseObject({
      state: z.enum(JOURNEY_WIRE_STATES),
      read: z.number().int().min(0),
      matched: z.number().int().min(0),
      harness: z.string().min(1).nullable(),
    })
    .nullable()
    .optional(),
});
export type StoredIdentity = z.infer<typeof storedIdentitySchema>;

/** Who drove one step, as the run stores and the page reads it. */
export interface StepDriver {
  readonly kind: JourneyStepDriver;
  readonly rule: JourneyStepDriverRule;
  readonly p: number | null;
}

/**
 * What a journey's page needs that no column holds: the engine's journey
 * whole (each member's probability and path, and the partial order), every
 * link touching its events, its events' ambiguities, the clock offsets of
 * the instances its events ran on, and who drove each of its browser steps
 * that recorded frames.
 */
export const linkedJourneyDetailSchema = z
  .object({
    journey: journeySchema,
    links: z.array(linkSchema),
    ambiguities: z.array(ambiguitySchema),
    clockOffsets: z.array(clockOffsetSchema),
    /**
     * Absent from a journey the API before 202611031100 stored beside it,
     * in the minutes between that migration and its own replacement: a
     * settled journey is never linked again, so its steps have no driver.
     */
    drivers: z.array(storedDriverSchema).optional(),
    /**
     * Absent from a journey linked before 202611051300, or by the API before
     * it in the minutes of its own replacement: nothing was read of how it
     * behaved.
     */
    behaviour: storedBehaviourSchema.optional(),
    /** Absent from a journey linked before who runs it and the harness's state were kept. */
    identity: storedIdentitySchema.optional(),
    /** The exact projection used for the current result, absent on legacy results. */
    telemetry: telemetryProjectionSchema.optional(),
  })
  .strict();

export type LinkedJourneyDetail = z.infer<typeof linkedJourneyDetailSchema>;

/** Where an event stood: its journey and how it was placed there. */
export interface Placement {
  readonly journeyId: string;
  readonly state: JourneyMemberState;
}

export interface JourneyOutput {
  readonly id: string;
  readonly anchorEventId: string;
  readonly anchorBasis: 'principal' | 'earliest';
  readonly events: number;
  readonly proven: number;
  readonly inferred: number;
  readonly ambiguous: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly lastReceivedAt: Date;
  readonly surfaces: readonly JourneySurface[];
  /** What its events join on (`joinKeysOf`): how a later run finds it. */
  readonly keys: readonly string[];
  readonly detail: LinkedJourneyDetail;
}

/**
 * The linker's output names an event its input did not hold: the linker and
 * the store disagree, which is a bug in one of them.
 */
export class InconsistentLinkageError extends Error {
  override readonly name = 'InconsistentLinkageError';
}

/**
 * When a journey's members start and end, and when the last arrived, in one
 * pass: a journey can hold more members than a call may take arguments.
 */
function spanOf(members: readonly LinkageEvent[]) {
  let startMs = Infinity;
  // The latest time any member names.
  let endMs = -Infinity;
  let lastReceived = -Infinity;
  for (const event of members) {
    startMs = Math.min(startMs, event.start);
    endMs = Math.max(endMs, event.start, event.end ?? event.start);
    lastReceived = Math.max(lastReceived, event.observedAt);
  }
  return { startMs, endMs, lastReceivedAt: new Date(lastReceived) };
}

/** Each journey as its row stores it, and where every event now stands. */
/** Positions of items under each key, in the items' own order. */
function positionsBy<Item>(
  items: readonly Item[],
  keysOf: (item: Item) => readonly string[],
): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  items.forEach((item, position) => {
    for (const key of keysOf(item)) {
      const held = positions.get(key);
      if (held === undefined) positions.set(key, [position]);
      else held.push(position);
    }
  });
  return positions;
}

/** The items under any of the keys, once each, in their own order. */
function collect<Item>(
  items: readonly Item[],
  positions: ReadonlyMap<string, readonly number[]>,
  keys: Iterable<string>,
): Item[] {
  const found = new Set<number>();
  for (const key of keys)
    for (const position of positions.get(key) ?? []) found.add(position);
  return [...found]
    .sort((a, b) => a - b)
    .flatMap((position) => {
      const item = items[position];
      return item === undefined ? [] : [item];
    });
}

export function journeysOf(
  linkage: Linkage,
  events: readonly LinkageEvent[],
  /** Who drove each browser step that recorded frames, by event id. */
  drivers: ReadonlyMap<string, StepDriver>,
): { journeys: JourneyOutput[]; placements: Map<string, Placement> } {
  const eventById = new Map(events.map((event) => [event.id, event]));
  const placements = new Map<string, Placement>();
  // Indexed once, so each journey collects its own instead of scanning all.
  const linksByEvent = positionsBy(linkage.links, (candidate) => [
    candidate.from,
    candidate.to,
  ]);
  const ambiguitiesByEvent = positionsBy(linkage.ambiguities, (ambiguity) => [
    ambiguity.eventId,
  ]);
  const offsets = linkage.quality.clockOffsets;
  const offsetsByInstance = positionsBy(offsets, (offset) => [offset.instance]);
  const journeys = linkage.journeys.map((journey): JourneyOutput => {
    const members = journey.events.map((member) => {
      const event = eventById.get(member.eventId);
      if (event === undefined)
        throw new InconsistentLinkageError(
          'A linked journey holds an event the run did not read.',
        );
      placements.set(member.eventId, {
        journeyId: journey.id,
        state: member.state,
      });
      return event;
    });
    const ids = new Set(members.map((event) => event.id));
    const instances = new Set(
      members.flatMap((event) =>
        event.resource.serviceInstanceId === null
          ? []
          : [event.resource.serviceInstanceId],
      ),
    );
    const states = (state: JourneyMemberState) =>
      journey.events.filter((member) => member.state === state).length;
    const seenSurfaces = new Set(members.map((event) => event.surface));
    return {
      id: journey.id,
      anchorEventId: journey.anchor.eventId,
      anchorBasis: journey.anchor.basis,
      events: members.length,
      proven: states('proven'),
      inferred: states('inferred'),
      ambiguous: states('ambiguous'),
      ...spanOf(members),
      surfaces: SURFACES.filter((surface) => seenSurfaces.has(surface)),
      keys: [...new Set(members.flatMap(joinKeysOf))],
      detail: {
        journey,
        links: collect(linkage.links, linksByEvent, ids),
        ambiguities: collect(linkage.ambiguities, ambiguitiesByEvent, ids),
        clockOffsets: collect(offsets, offsetsByInstance, instances),
        drivers: members.flatMap((event) => {
          const driver = drivers.get(event.id);
          return driver === undefined ? [] : [{ eventId: event.id, ...driver }];
        }),
      },
    };
  });
  return { journeys, placements };
}

export interface Revision {
  readonly kind: JourneyRevisionKind;
  /** A merge's or a re-anchoring's new journey; a split's old one. */
  readonly journeyId: string;
  readonly relatedJourneyIds: readonly string[];
  readonly events: number;
}

const RANK: Readonly<Record<JourneyMemberState, number>> = {
  ambiguous: 0,
  inferred: 1,
  proven: 2,
};

function tally<Key, Inner>(
  into: Map<Key, Map<Inner, number>>,
  key: Key,
  inner: Inner,
): void {
  const counts = into.get(key) ?? new Map<Inner, number>();
  counts.set(inner, (counts.get(inner) ?? 0) + 1);
  into.set(key, counts);
}

function total(counts: ReadonlyMap<unknown, number>): number {
  return [...counts.values()].reduce((sum, count) => sum + count, 0);
}

function sortedKeys(counts: ReadonlyMap<string, number>): string[] {
  return [...counts.keys()].sort();
}

/** What became of one old journey: split, re-anchored, or neither. */
function splitOrReanchored(
  journeyId: string,
  targets: ReadonlyMap<string, number>,
  backward: ReadonlyMap<string, ReadonlyMap<string, number>>,
): Revision[] {
  if (targets.size >= 2)
    return [
      {
        kind: 'split',
        journeyId,
        relatedJourneyIds: sortedKeys(targets),
        events: total(targets),
      },
    ];
  const [target] = targets.keys();
  return target !== undefined &&
    target !== journeyId &&
    backward.get(target)?.size === 1
    ? [
        {
          kind: 'reanchored',
          journeyId: target,
          relatedJourneyIds: [journeyId],
          events: total(targets),
        },
      ]
    : [];
}

/**
 * How a run changed the journeys it replaced, read over the events both the
 * old journeys and the new ones hold. A new journey holding events of two or
 * more old ones merged them; an old journey whose events went to two or more
 * new ones was split; one that went whole to a journey of another id was
 * re-anchored. Events placed with more certainty than before are upgraded,
 * with less, downgraded. An event no journey held before is new, not a
 * revision.
 */
export function revisionsOf(
  previous: ReadonlyMap<string, Placement>,
  placements: ReadonlyMap<string, Placement>,
): Revision[] {
  const forward = new Map<string, Map<string, number>>();
  const backward = new Map<string, Map<string, number>>();
  const upgraded = new Map<string, number>();
  const downgraded = new Map<string, number>();
  for (const [eventId, before] of previous) {
    const after = placements.get(eventId);
    if (after === undefined)
      throw new InconsistentLinkageError(
        'A run left out an event of a journey it replaced.',
      );
    tally(forward, before.journeyId, after.journeyId);
    tally(backward, after.journeyId, before.journeyId);
    const change = RANK[after.state] - RANK[before.state];
    const moved = change > 0 ? upgraded : change < 0 ? downgraded : null;
    moved?.set(after.journeyId, (moved.get(after.journeyId) ?? 0) + 1);
  }

  const revisions: Revision[] = [
    ...[...backward]
      .filter(([, sources]) => sources.size >= 2)
      .map(([journeyId, sources]) => ({
        kind: 'merged' as const,
        journeyId,
        relatedJourneyIds: sortedKeys(sources),
        events: total(sources),
      })),
    ...[...forward].flatMap(([journeyId, targets]) =>
      splitOrReanchored(journeyId, targets, backward),
    ),
    ...[...upgraded].map(([journeyId, events]) => ({
      kind: 'upgraded' as const,
      journeyId,
      relatedJourneyIds: [],
      events,
    })),
    ...[...downgraded].map(([journeyId, events]) => ({
      kind: 'downgraded' as const,
      journeyId,
      relatedJourneyIds: [],
      events,
    })),
  ];
  return revisions.sort(
    (a, b) =>
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
      (a.journeyId < b.journeyId ? -1 : a.journeyId > b.journeyId ? 1 : 0),
  );
}

export interface SurfaceCoverage {
  readonly surface: JourneySurface;
  readonly state: 'receiving' | 'not_observed' | 'not_observable';
  readonly events: number;
  readonly sources: number;
}

/**
 * Every surface, by what arrived from it in the window and how many live
 * sources say they capture it: receiving, watched but quiet (not observed),
 * or watched by nobody (not observable).
 */
export function coverageOf(
  liveSources: ReadonlyMap<JourneySurface, number>,
  recentEvents: ReadonlyMap<JourneySurface, number>,
): SurfaceCoverage[] {
  return SURFACES.map((surface) => {
    // A surface no source captures, or nothing arrived from, has no row.
    const events = recentEvents.get(surface) ?? 0;
    const sources = liveSources.get(surface) ?? 0;
    return {
      surface,
      state:
        events > 0
          ? 'receiving'
          : sources > 0
            ? 'not_observed'
            : 'not_observable',
      events,
      sources,
    };
  });
}
