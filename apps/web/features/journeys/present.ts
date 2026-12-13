import type {
  Journey,
  JourneyActor,
  JourneyActorBasis,
  JourneyInspection,
} from '@agentrail/contracts';
import { journeysCopy as copy } from './copy';

export function actorName(actor: JourneyActor) {
  return (
    actor.name ??
    (actor.kind === 'agent' ? copy.unnamedAgent : copy.actor(actor.kind))
  );
}

// The page or call the journey started on, as the list shows it.
export function entryText(entry: Journey['entry']) {
  if (entry.http === null) return copy.kindLabel(entry.kind, entry.surface);
  return `${entry.http.host}${entry.http.path}`;
}

type Behaviour = NonNullable<JourneyInspection['behaviour']>;

// What the wire said beside a named harness: the library a row knows, that
// the name was declared too, or, where only its own word names it, that no
// call could be compared.
function namedWire(
  state: NonNullable<Behaviour['harnessState']>,
  basis: JourneyActorBasis,
) {
  if (state.wire === undefined) return null;
  if (state.row != null && state.row.name !== state.names[0])
    return copy.harnessLibrary(state.row.name, state.row.measuredOn);
  if (state.wire === 'not_read')
    return basis === 'declared' ? copy.harnessNotRead : null;
  return state.alsoDeclared === true ? copy.harnessAlsoDeclared : null;
}

// Why its calls' headers named a harness, or named none. Two rows say so in
// the harness's own line.
function readingLine(reading: Behaviour['wireReading']) {
  if (reading == null) return null;
  const { state, read, matched, harness } = reading;
  if (state === 'not_read') return copy.wireNotRead;
  if (state === 'no_match') return copy.wireNoMatch(read);
  if (state === 'mixed' || harness === null) return null;
  return state === 'outnumbered'
    ? copy.wireOutnumbered(matched, read, harness)
    : copy.wireMatched(matched, read, harness);
}

// One line of what the wire said under the harness: beside a named one, what
// it said of that name, else why the headers named it; where none is known,
// why the headers named none. A check's name needs no wire to stand on, and
// two harnesses or a conflict say theirs in their own line.
function wireLine(behaviour: JourneyInspection['behaviour']) {
  if (behaviour === null) return null;
  const state = behaviour.harnessState ?? null;
  const { harness } = behaviour;
  if (state !== null && state.state !== 'named') return null;
  const said =
    state === null || harness === null ? null : namedWire(state, harness.basis);
  if (said !== null || harness?.basis === 'verified') return said;
  return readingLine(behaviour.wireReading);
}

// Who built the agent, for the journey's header. Nothing read and nothing
// known are different things: one predates reading it, the other looked. Two
// harnesses on one journey are a state of their own, never one of the two.
export function whoBuilt(behaviour: JourneyInspection['behaviour']) {
  const state = behaviour?.harnessState ?? null;
  const operator = behaviour?.operator ?? null;
  return {
    harness: behaviour?.harness ?? null,
    // The version its steps gave the harness, or that they gave several.
    version:
      state === null || state.state !== 'named' || state.versions.length === 0
        ? null
        : state.versions.length === 1
          ? copy.harnessVersion(state.versions[0] ?? '')
          : copy.harnessVersions(state.versions),
    mixed: state?.state === 'mixed' ? copy.harnessMixed(state.names) : null,
    wire: wireLine(behaviour),
    operator:
      operator === null
        ? null
        : {
            name: operator.name ?? copy.operatorUnnamed,
            how: copy.operatorVia(operator.via, operator.category),
          },
    model: behaviour?.model ?? null,
    missing:
      behaviour === null ? copy.behaviourNotRead : copy.behaviourNotKnown,
    disagreement:
      behaviour?.disagreement == null
        ? null
        : copy.disagreement(
            behaviour.disagreement.declared,
            behaviour.disagreement.behaved,
          ),
  };
}
