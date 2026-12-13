import { type LinkageEvent } from '@agentrail/capture-schema';

import type {
  JourneyBehaviour,
  LinkingEngine,
} from '../../ports/linking-engine.js';
import { actorStepOf, type ActorStep } from './actors.js';
import { identityOf, type JourneyIdentity } from './identity.js';
import {
  InconsistentLinkageError,
  type LinkedJourneyDetail,
} from './output.js';
import { provenMembersOf } from './proof-path.js';
import { stepsOf } from './views.js';

export interface JourneySummary {
  readonly entryEventId: string;
  readonly identity: JourneyIdentity;
  /** The behaviour read, including any fallback-harness observed model. */
  readonly read: JourneyBehaviour;
  /** Its proven steps, as who walked it is read from them. */
  readonly proven: readonly ActorStep[];
}

/**
 * Where a journey begins and who walked it, as its row keeps them for the
 * members' list, worked out once when it is linked: its first step in the
 * journey's order, which is not its anchor when a later step signed in, and
 * who it is (`identity.ts`), from its proven steps alone, their drivers
 * among them: those joined to its anchor by proof, held or not. A step
 * joined by inference shows in the journey and names nothing of it. Where
 * its harness is named and its behaviour read named no model, the engine
 * may still name the one its proven steps show (`observedModel`).
 */
export function summaryOf(
  detail: LinkedJourneyDetail,
  eventById: ReadonlyMap<string, LinkageEvent>,
  read: JourneyBehaviour | undefined,
  engine: Pick<LinkingEngine, 'observedModel'>,
): JourneySummary {
  if (read === undefined)
    throw new InconsistentLinkageError(
      'A linked journey came back from the linker with no behaviour read.',
    );
  const members = detail.journey.events.map((member) => {
    const event = eventById.get(member.eventId);
    if (event === undefined)
      throw new InconsistentLinkageError(
        'A linked journey holds an event the run did not read.',
      );
    return event;
  });
  const [entry] = stepsOf(detail, members);
  // The engine makes no journey without a member.
  if (entry === undefined)
    throw new InconsistentLinkageError('A linked journey has no steps.');
  // Stored without drivers: none of its steps was read for one.
  const drivers = new Map(
    (detail.drivers ?? []).map((driver) => [driver.eventId, driver.kind]),
  );
  const stepOf = (event: LinkageEvent) =>
    actorStepOf(event, drivers.get(event.id) ?? null);
  const byProof = provenMembersOf(detail.journey, detail.links);
  const every = members.map(stepOf);
  const provenEvents = members.filter(({ id }) => byProof.has(id));
  const proven = provenEvents.map(stepOf);
  let identity = identityOf(proven, read, every);
  let resolvedRead = read;
  if (
    read.model === null &&
    identity.harness?.state === 'named' &&
    identity.harness.name !== null
  ) {
    const observed = engine.observedModel({
      provenEvents,
      clockOffsets: detail.clockOffsets,
      harness: identity.harness.name,
    });
    if (observed !== null) {
      resolvedRead = { ...read, model: observed };
      identity = {
        ...identity,
        model: { name: observed.name, basis: 'observed', p: observed.p },
      };
    }
  }
  return {
    entryEventId: entry.eventId,
    identity,
    read: resolvedRead,
    proven,
  };
}
