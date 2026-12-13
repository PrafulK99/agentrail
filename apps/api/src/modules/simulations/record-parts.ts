import {
  partStateSchema,
  SIMULATION_ARTIFACT_KINDS,
  simulationArtifactKindSchema,
  type PartState,
  type RecordParts,
  type SimulationArtifactKind,
  type WorkflowContent,
} from '@agentrail/contracts';
import { z } from 'zod';

/**
 * Which parts of an attempt's record a run has, and what an ending stores
 * about each. One closed set names both
 * the files and their completeness: the artifact kinds.
 */

/** Every part, each with its state: what `record_parts` holds. */
export type StoredParts = Readonly<Record<SimulationArtifactKind, PartState>>;

/** What a run was launched with that decides which parts it can have. */
export interface PartFacts {
  /** The workflow version's browser setup; null with no browser or no version. */
  readonly browserSetup: string | null;
  readonly productStart: string | null;
  /** Null when the run is given no key. */
  readonly keyPlacement: string | null;
  /** The attempt signed in or restored a saved state before the agent. */
  readonly startedSignedIn: boolean;
  /**
   * The workflow version's content; null for a run with no version;
   * `unreadable` when the stored content doesn't parse, so whether it has
   * seeds or state reads isn't known.
   */
  readonly content:
    Pick<WorkflowContent, 'seed' | 'results'> | null | 'unreadable';
  /** How many simulated-user files the API stored for the attempt. */
  readonly simulatedUserFiles: number;
}

/**
 * A part applies when the run could produce it: a browser with a browser
 * setup, the setup log with a key, a seed, or a sign-in or a restored state
 * (the attempt's "started signed in"), the state read with a `state_read` signal, and
 * the simulated user's files once the API wrote one. The other six always do.
 */
export function partApplies(
  part: SimulationArtifactKind,
  facts: PartFacts,
): boolean {
  switch (part) {
    case 'browser':
      return facts.browserSetup !== null;
    case 'setup':
      // Unknown content may have seeds: the part applies, so a swept attempt
      // says it is incomplete rather than that it never existed.
      if (facts.content === 'unreadable') return true;
      return (
        facts.keyPlacement !== null ||
        (facts.content?.seed.length ?? 0) > 0 ||
        facts.startedSignedIn
      );
    case 'state_read':
      if (facts.content === 'unreadable') return true;
      return (
        facts.content?.results.some((result) =>
          result.signals.some((signal) => signal.kind === 'state_read'),
        ) ?? false
      );
    case 'simulated_user':
      return facts.simulatedUserFiles > 0;
    case 'stream':
    case 'stderr':
    case 'session':
    case 'workspace':
    case 'diff':
    case 'network':
      return true;
  }
}

/** A reported attempt: the runner's nine parts and the API's own. */
export function reportedParts(
  reported: RecordParts,
  simulatedUserFiles: number,
): StoredParts {
  return {
    ...reported,
    simulated_user:
      simulatedUserFiles > 0
        ? { state: 'complete' }
        : { state: 'not_applicable' },
  };
}

/**
 * An attempt the lease sweep closed: nothing was reported, so every part the
 * run could have produced is incomplete with the same sentence, and the rest
 * are not applicable.
 */
export function sweptParts(facts: PartFacts, note: string): StoredParts {
  return Object.fromEntries(
    SIMULATION_ARTIFACT_KINDS.map((part) => [
      part,
      partApplies(part, facts)
        ? { state: 'incomplete', note }
        : { state: 'not_applicable' },
    ]),
  ) as StoredParts;
}

/**
 * The run page's view of the record until it shows each part: complete unless
 * a part is incomplete, with those parts' notes, in part order, joined. A
 * swept attempt gives every part the same sentence, which is said once.
 */
export function evidenceOfParts(parts: StoredParts): {
  readonly complete: boolean;
  readonly note: string | null;
} {
  const notes = [
    ...new Set(
      SIMULATION_ARTIFACT_KINDS.flatMap((part) => {
        const state = parts[part];
        return state.state === 'incomplete' ? [state.note] : [];
      }),
    ),
  ];
  return {
    complete: notes.length === 0,
    note: notes.length === 0 ? null : notes.join(' '),
  };
}

/** An attempt's stored `record_parts`: every part, the simulated user's included. */
export const storedPartsSchema = z.record(
  simulationArtifactKindSchema,
  partStateSchema,
);

/**
 * An attempt's stored `record_parts` read back for the run page: null while
 * the attempt has no ending. The column holds what an ending wrote, so a
 * value that does not parse is a broken row, and the parse says so.
 */
export function evidenceOfStored(
  stored: unknown,
): { readonly complete: boolean; readonly note: string | null } | null {
  if (stored === null) return null;
  return evidenceOfParts(storedPartsSchema.parse(stored));
}
