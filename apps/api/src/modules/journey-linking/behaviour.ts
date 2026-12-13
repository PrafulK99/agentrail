import type { JourneyActor, JourneyBehaviourView } from '@agentrail/contracts';
import type { JourneyBehaviour } from '../../ports/linking-engine.js';

import { KNOWN_AGENT_NAMES } from '../../domain/agent-names.js';
import type { ActorStep } from './actors.js';
import { checkedName, type JourneyIdentity } from './identity.js';
import {
  InconsistentLinkageError,
  type StoredBehaviour,
  type StoredIdentity,
} from './output.js';

/**
 * What a journey's behaviour showed beside what it says of itself, as
 * its detail stores it and its page reads it. The engine reads the wire and
 * never a name; `identity.ts` is where the two meet, and both shapes here are
 * written from what it returns.
 */

/**
 * The agent a journey says it is: exactly a name the product gives one, which
 * a library's never is: a shell tool's `curl` from inside a harness declares
 * no harness. Matched whole: words inside a host or a client id are what
 * `codex.attacker.example` is made of, and no claim anything can compare.
 */
function declaredAgent({ name }: JourneyActor): string | null {
  return name !== null && KNOWN_AGENT_NAMES.has(name) ? name : null;
}

/** `Claude` agrees with `Claude Code`: the harness is that family's. */
function agrees(declared: string, harness: string): boolean {
  return declared === harness || harness.startsWith(`${declared} `);
}

/**
 * A journey's behaviour in the shape an older API reads: the wire's
 * harness, the model, and what the journey declares beside them, from its
 * proven steps.
 */
export function storedBehaviourOf(
  read: JourneyBehaviour | undefined,
  actor: JourneyActor,
  steps: readonly ActorStep[],
): StoredBehaviour {
  if (read === undefined)
    throw new InconsistentLinkageError(
      'A linked journey came back from the linker with no behaviour read.',
    );
  const { harness, model } = read;
  const name = declaredAgent(actor);
  return {
    harness:
      harness === null
        ? null
        : {
            name: harness.name,
            rule: harness.rule,
            evidenceEventIds: [...harness.evidenceEventIds],
          },
    model,
    declared:
      name === null
        ? null
        : {
            name,
            verified: checkedName(name, steps),
            agrees: harness === null ? null : agrees(name, harness.name),
          },
  };
}

/** The identity a journey's detail keeps beside its row's columns. */
export function storedIdentityOf(identity: JourneyIdentity): StoredIdentity {
  const { operator, harness, model, wireReading } = identity;
  return {
    operator: operator === null ? null : { ...operator },
    ...(model === null ? {} : { model }),
    harness:
      harness === null
        ? null
        : {
            ...harness,
            names: [...harness.names],
            versions: [...harness.versions],
            row: harness.row === null ? null : { ...harness.row },
          },
    wireReading: wireReading === null ? null : { ...wireReading },
  };
}

/** The harness and model of a journey linked before its identity was kept. */
function legacyView(stored: StoredBehaviour): JourneyBehaviourView {
  const { harness, model, declared } = stored;
  const knownBy = (): JourneyBehaviourView['harness'] => {
    if (declared?.verified === true)
      return { name: declared.name, basis: 'verified' };
    if (harness !== null) return { name: harness.name, basis: 'observed' };
    return declared === null
      ? null
      : { name: declared.name, basis: 'declared' };
  };
  return {
    harness: knownBy(),
    model:
      model === null
        ? null
        : { name: model.name, basis: 'observed', p: model.p },
    disagreement:
      harness !== null && declared?.agrees === false
        ? { declared: declared.name, behaved: harness.name }
        : null,
  };
}

/** Who runs the agent, as a reader is sent it: the fields this API knows. */
function operatorView(
  operator: StoredIdentity['operator'],
): JourneyBehaviourView['operator'] {
  return operator === null
    ? null
    : { name: operator.name, via: operator.via, category: operator.category };
}

/** The harness's state, names and versions, with what the wire read where it was kept. */
function harnessStateView(
  harness: StoredIdentity['harness'],
): JourneyBehaviourView['harnessState'] {
  if (harness === null) return null;
  const { state, names, versions, wire, row, alsoDeclared } = harness;
  return {
    state,
    names: [...names],
    versions: [...versions],
    ...(wire === undefined
      ? {}
      : {
          wire,
          row:
            row == null ? null : { name: row.name, measuredOn: row.measuredOn },
          alsoDeclared: alsoDeclared ?? false,
        }),
  };
}

/** Why the wire rows named the harness or none, as a reader is sent it: the fields this API knows. */
function wireReadingView(
  reading: Exclude<StoredIdentity['wireReading'], undefined>,
): JourneyBehaviourView['wireReading'] {
  return reading === null
    ? null
    : {
        state: reading.state,
        read: reading.read,
        matched: reading.matched,
        harness: reading.harness,
      };
}

/**
 * What a member reads: the harness the identity named, the one the list
 * shows too, with how it is known; the model and who runs the agent; the
 * harness's state, names, versions and
 * wire reading; and why the wire rows named it or none, which a reader that
 * did not ask for them (`journeys-reader.ts`) never receives. A journey
 * linked before its identity was kept reads as it always did, and one linked
 * before its wire reading was kept has none until it is relabelled.
 */
export function behaviourView(
  stored: StoredBehaviour | undefined,
  identity: StoredIdentity | undefined,
): JourneyBehaviourView | null {
  if (stored === undefined) return null;
  if (identity === undefined) return legacyView(stored);
  const { harness } = identity;
  const { model } = stored;
  const [claimed, behaved] = harness?.names ?? [];
  return {
    harness:
      harness?.state === 'named' && harness.name !== null
        ? { name: harness.name, basis: harness.basis }
        : null,
    model:
      identity.model !== undefined
        ? identity.model
        : model === null
          ? null
          : { name: model.name, basis: 'observed', p: model.p },
    disagreement:
      harness?.state === 'conflict' &&
      claimed !== undefined &&
      behaved !== undefined
        ? { declared: claimed, behaved }
        : null,
    operator: operatorView(identity.operator),
    harnessState: harnessStateView(harness),
    ...(identity.wireReading === undefined
      ? {}
      : { wireReading: wireReadingView(identity.wireReading) }),
  };
}
