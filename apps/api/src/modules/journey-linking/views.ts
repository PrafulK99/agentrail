import type { Link } from '@agentrail/capture-schema';
import type { LinkageEvent } from '@agentrail/capture-schema';

import { stepCallerOf } from '../../domain/step-caller.js';
import {
  InconsistentLinkageError,
  type LinkedJourneyDetail,
} from './output.js';

/**
 * A stored journey step by step, built from its stored detail and its
 * events: pure. The shapes are Core's own, read off the linker's events and
 * links. The list and detail views share these shapes.
 */

export type LinkedJourneyStepView = ReturnType<typeof stepView>;
export type LinkedJourneyLinkView = ReturnType<typeof linkView>;
export interface LinkedJourneyAmbiguityView {
  readonly eventId: string;
  readonly candidates: string[];
  readonly reason: string;
}

function linkView(candidate: Link, members: ReadonlySet<string>) {
  return {
    id: candidate.id,
    rule: candidate.rule,
    status: candidate.status,
    from: candidate.from,
    to: candidate.to,
    inJourney: members.has(candidate.from) && members.has(candidate.to),
    causal: candidate.causal,
    identifier: candidate.identifier,
    reason: candidate.reason,
    lane: candidate.lane,
    checks: candidate.checks.map((check) => ({
      name: check.name,
      passed: check.passed,
    })),
    p: candidate.p,
    evidence:
      candidate.evidence === null
        ? null
        : candidate.evidence.map((signal) => ({ ...signal })),
  };
}

/** A clock's correction for each event, from the stored offsets of its instance. */
function offsetsOf(detail: LinkedJourneyDetail) {
  const offsets = new Map(
    detail.clockOffsets.map((offset) => [offset.instance, offset.offsetMs]),
  );
  return (event: LinkageEvent) =>
    event.resource.serviceInstanceId === null
      ? 0
      : (offsets.get(event.resource.serviceInstanceId) ?? 0);
}

function stepView(
  event: LinkageEvent,
  member: LinkedJourneyDetail['journey']['events'][number],
  layer: number,
  offsetOf: (event: LinkageEvent) => number,
) {
  return {
    eventId: event.id,
    layer,
    surface: event.surface,
    kind: event.kind,
    clock: event.clock,
    service: event.resource.serviceName,
    instance: event.resource.serviceInstanceId,
    start: event.start,
    end: event.end,
    correctedStart: event.start - offsetOf(event),
    correctedEnd: event.end === null ? null : event.end - offsetOf(event),
    http:
      event.http === null
        ? null
        : {
            method: event.http.method,
            host: event.http.host,
            path: event.http.path,
            status: event.http.status,
          },
    client: stepCallerOf(event).name,
    userAgent: event.actor.userAgent,
    location: event.actor.location ?? null,
    principal:
      event.principal === null
        ? null
        : { kind: event.principal.kind, id: event.principal.id },
    state: member.state,
    p: member.p,
    placedBy: member.via,
  };
}

/** Each step in the journey's order: layer by layer, each by corrected start. */
export function stepsOf(
  detail: LinkedJourneyDetail,
  events: readonly LinkageEvent[],
): LinkedJourneyStepView[] {
  const eventById = new Map(
    (detail.telemetry?.events ?? events).map((event) => [event.id, event]),
  );
  const offsetOf = offsetsOf(detail);
  const placement = new Map(
    detail.journey.events.map((member) => [member.eventId, member]),
  );
  return detail.journey.order.layers.flatMap((concurrent, layer) =>
    concurrent
      .map((eventId) => {
        const event = eventById.get(eventId);
        const member = placement.get(eventId);
        if (event === undefined || member === undefined)
          throw new InconsistentLinkageError(
            'A stored journey orders an event it does not hold.',
          );
        return { event, member };
      })
      .sort(
        (a, b) =>
          a.event.start -
            offsetOf(a.event) -
            (b.event.start - offsetOf(b.event)) ||
          (a.event.id < b.event.id ? -1 : 1),
      )
      .map(({ event, member }) => stepView(event, member, layer, offsetOf)),
  );
}

/**
 * These steps, already ordered and placed in their layers, each with its
 * event: a page of a journey, read from the part of its detail that touches
 * them.
 */
export function placedStepsOf(
  places: readonly { readonly eventId: string; readonly layer: number }[],
  detail: LinkedJourneyDetail,
  events: readonly LinkageEvent[],
): { step: LinkedJourneyStepView; event: LinkageEvent }[] {
  const eventById = new Map(events.map((event) => [event.id, event]));
  const offsetOf = offsetsOf(detail);
  const placement = new Map(
    detail.journey.events.map((member) => [member.eventId, member]),
  );
  return places.map(({ eventId, layer }) => {
    const event = eventById.get(eventId);
    const member = placement.get(eventId);
    if (event === undefined || member === undefined)
      throw new InconsistentLinkageError(
        'A stored journey orders an event it does not hold.',
      );
    return { step: stepView(event, member, layer, offsetOf), event };
  });
}

/** Every link touching the journey, and its steps' ambiguities. */
export function linksOf(detail: LinkedJourneyDetail): {
  links: LinkedJourneyLinkView[];
  ambiguities: LinkedJourneyAmbiguityView[];
} {
  const members = new Set(
    detail.journey.events.map((member) => member.eventId),
  );
  return {
    links: detail.links.map((candidate) => linkView(candidate, members)),
    ambiguities: detail.ambiguities.map((ambiguity) => ({
      eventId: ambiguity.eventId,
      candidates: [...ambiguity.candidates],
      reason: ambiguity.reason,
    })),
  };
}
