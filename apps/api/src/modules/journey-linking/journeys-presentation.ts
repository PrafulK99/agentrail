import { createHash } from 'node:crypto';
import {
  JOURNEY_PROOF_CHECKS,
  type JourneyStep,
  type JourneyStepPage,
} from '@agentrail/contracts';
import { isNestedCall, NESTED_CALL } from '@agentrail/capture-schema';
import { type LinkageEvent } from '@agentrail/capture-schema';
import {
  InconsistentLinkageError,
  type LinkedJourneyDetail,
} from './output.js';

export const journeyReference = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * Explicit customer projection of a page of steps, from the part of the
 * journey's detail that touches them. Never return identifiers hidden inside
 * link ids.
 */
export function presentJourneySteps(input: {
  readonly steps: readonly JourneyStep[];
  readonly detail: LinkedJourneyDetail;
  readonly events: readonly LinkageEvent[];
  readonly layers: ReadonlyMap<string, number>;
  /** Of the events these steps' links reach, the ones in this journey. */
  readonly inJourney: ReadonlySet<string>;
  readonly runId: string;
  readonly accessibleJourneyIds: ReadonlySet<string>;
}): Pick<JourneyStepPage, 'items' | 'links' | 'edges' | 'ambiguities'> {
  const { detail, events, inJourney } = input;
  const eventById = new Map(events.map((event) => [event.id, event]));
  const members = new Map(
    detail.journey.events.map((member) => [member.eventId, member]),
  );
  const offsets = new Map(
    detail.clockOffsets.map((offset) => [offset.instance, offset]),
  );
  const links = new Map(detail.links.map((link) => [link.id, link]));
  const external = new Map<string, number>();
  for (const link of detail.links) {
    if (inJourney.has(link.from) && inJourney.has(link.to)) continue;
    for (const id of [link.from, link.to])
      if (inJourney.has(id)) external.set(id, (external.get(id) ?? 0) + 1);
  }
  const items = input.steps.map((step) => {
    const event = eventById.get(step.eventId);
    const member = members.get(step.eventId);
    const layer = input.layers.get(step.eventId);
    if (event === undefined || member === undefined || layer === undefined)
      throw new InconsistentLinkageError(
        'The inspection refers to an event outside its stored reconstruction.',
      );
    if (member.via !== null && !links.has(member.via))
      throw new InconsistentLinkageError(
        'An inspected step refers to a missing placement link.',
      );
    const offset =
      event.resource.serviceInstanceId === null
        ? undefined
        : offsets.get(event.resource.serviceInstanceId);
    return {
      ...step,
      context: {
        isAnchor: step.eventId === detail.journey.anchor.eventId,
        placement: member.state,
        viaLinkId: member.via === null ? null : journeyReference(member.via),
        layer,
        sourceAt: new Date(event.start).toISOString(),
        receivedAt: new Date(event.observedAt).toISOString(),
        clock: {
          offsetMs: offset?.offsetMs ?? null,
          basis: offset?.basis ?? ('unavailable' as const),
        },
        signature:
          event.actor.signature === null
            ? null
            : {
                outcome: event.actor.signature.outcome,
                agent: event.actor.signature.agent,
              },
        registration: registrationOf(event, input.runId),
        externalLinks: external.get(step.eventId) ?? 0,
      },
    };
  });
  return {
    items,
    links: detail.links
      .filter((link) => inJourney.has(link.from) && inJourney.has(link.to))
      .map((link) => ({
        id: journeyReference(link.id),
        from: link.from,
        to: link.to,
        // A nested call's link is inferred and named apart: no model scored it.
        rule: isNestedCall(link) ? NESTED_CALL : link.rule,
        status: link.status,
        causal: link.causal,
        estimate: isNestedCall(link) ? null : link.p,
        checks: link.checks.map((check) => ({
          name:
            JOURNEY_PROOF_CHECKS.find((name) => name === check.name) ??
            'other_condition',
          passed: check.passed,
        })),
      })),
    edges: detail.journey.order.edges.map((edge) => ({ ...edge })),
    ambiguities: detail.ambiguities.map((item) => ({
      eventId: item.eventId,
      alternatives: item.candidates.filter((id) =>
        input.accessibleJourneyIds.has(id),
      ).length,
    })),
  };
}

/** A digest, not an ordinal: a page cannot know the groups before it. */
function registrationOf(event: LinkageEvent, runId: string) {
  const registration = event.registration;
  if (registration === null) return null;
  return {
    phase: registration.phase,
    groupRef: journeyReference(
      `${runId}:${event.hashKeyId}:${registration.id}`,
    ),
  };
}
