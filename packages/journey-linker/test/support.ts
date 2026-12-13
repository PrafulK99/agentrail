import {
  linkageEventSchema,
  linkageSchema,
  mintMarker,
  type Linkage,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import { linkJourneys } from '../src/index.js';

export const TENANT = 'workspace-a';

type Overrides = Partial<Omit<LinkageEvent, 'actor'>> & {
  readonly actor?: Partial<LinkageEvent['actor']>;
};

/** A valid stored step on example.com, carrying no correlation key unless given one. */
export function event(id: string, start: number, overrides: Overrides = {}) {
  const { actor, ...rest } = overrides;
  return linkageEventSchema.parse({
    schemaVersion: 1,
    id,
    tenant: TENANT,
    surface: 'http',
    kind: 'http.request',
    start,
    end: null,
    observedAt: start,
    hashKeyId: null,
    clock: 'backend',
    emittedBy: 'argus',
    resource: { serviceName: 'api.example.com', serviceInstanceId: null },
    span: null,
    session: null,
    http: null,
    actor: {
      egress: null,
      userAgent: null,
      client: null,
      ...actor,
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    redactions: [],
    ...rest,
  });
}

export function span(
  traceId: string,
  spanId: string,
  more: Partial<NonNullable<LinkageEvent['span']>> = {},
): NonNullable<LinkageEvent['span']> {
  return {
    traceId,
    spanId,
    parentSpanId: null,
    kind: 'server',
    publicEntry: false,
    subtreeSpanIds: [],
    links: [],
    ...more,
  };
}

/** A response marker made from a fixed byte, so tests read the same each run. */
export function marker(byte: number): string {
  return mintMarker(new Uint8Array(8).fill(byte));
}

/** Links and checks the output is the stored shape, exactly. */
export function linked(
  events: readonly LinkageEvent[],
  tenant: string = TENANT,
): Linkage {
  const linkage = linkJourneys({ tenant, events });
  return linkageSchema.parse(linkage);
}

/** Each journey's member ids, sorted, the journeys sorted: what was joined. */
export function partition(linkage: Linkage): string[][] {
  return linkage.journeys
    .map((journey) => journey.events.map((member) => member.eventId).sort())
    .sort((a, b) => (a.join() < b.join() ? -1 : 1));
}

export function journeyOfEvent(linkage: Linkage, eventId: string) {
  const journey = linkage.journeys.find((candidate) =>
    candidate.events.some((member) => member.eventId === eventId),
  );
  if (journey === undefined) throw new Error(`No journey holds ${eventId}.`);
  return journey;
}
