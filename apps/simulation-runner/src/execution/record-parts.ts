import type {
  PartState,
  RecordParts,
  SimulationAssignment,
} from '@agentrail/contracts';

/**
 * Which parts of the record a run has, and whether each says everything that
 * happened; if not, what is missing and why. PURE. An incomplete part cannot
 * be built without its note.
 *
 * The note is read by customers, so it holds sentences written for them. What
 * a store refused, a path on this host or a tool's own error is never in it:
 * that is logged and reported, and the note says in one sentence that part of
 * the record was lost.
 */

/**
 * Something went wrong recording, collecting or storing part of the record:
 * "kept" rather than "stored", because a recording that stopped early lost
 * its part before anything was stored.
 */
export const PART_OF_RECORD_LOST =
  "Part of this attempt's record could not be kept.";

/** The attempt ended before any of its record was stored. */
export const RECORD_NOT_STORED = "This attempt's record could not be stored.";

/**
 * The three parts a run may not have. The other six -- the stream, stderr,
 * session, workspace, diff and network -- every run has.
 */
export interface PartsThatApply {
  /**
   * The run places a key, sends seeds, signs in, restores a saved state or
   * checks a sign-in token before the agent.
   */
  readonly setup: boolean;
  /** The workflow reads the product's state after the agent. */
  readonly state_read: boolean;
  /** The workflow names a browser setup. */
  readonly browser: boolean;
}

/**
 * From the assignment alone, by the same rule the API's `record-parts.ts`
 * applies (runtime LLD 17). A key the agent holds in its environment is not
 * one the runner can see, so with that placement `setup` applies only for a
 * seed, a sign-in, a restore or a token check.
 */
export function partsThatApply(
  assignment: Pick<SimulationAssignment, 'proxy' | 'browserSetup'>,
): PartsThatApply {
  const { proxy } = assignment;
  return {
    setup:
      proxy.keySwap !== undefined ||
      (proxy.keySwaps !== undefined && proxy.keySwaps.length > 0) ||
      proxy.seedRequests.length > 0 ||
      proxy.signIn !== undefined ||
      proxy.browserState !== undefined ||
      proxy.tokenCheck !== undefined,
    state_read: proxy.stateReads.length > 0,
    browser: assignment.browserSetup !== undefined,
  };
}

export interface RecordObservations {
  /**
   * What went wrong writing the stream or the error output to disk, producing
   * the archive, storing something, or reading what the image left: each in
   * the words of what refused it. Logged and reported, never in the note.
   * Not tied to one part, so each part the run has says it.
   */
  readonly problems: readonly string[];
  /**
   * We sent the stop and the container was still killed outright when its
   * grace period expired, so its entrypoint never reached the step that copies
   * the agent's session files out. This is the one case where nothing failed
   * and the record is still short.
   */
  readonly killedBeforeCollecting: boolean;
  /**
   * The agent ran and the image never marked its session as copied out: the
   * container was ended from outside before its entrypoint got that far.
   */
  readonly sessionNeverCollected: boolean;
  /**
   * The network proxy was killed at the end of its grace, before it wrote the
   * connections still open.
   */
  readonly networkKilledAtGrace: boolean;
  /** `argus-setup state-read` did not write the reads. */
  readonly stateReadNotWritten: boolean;
  /** The browser container ended while the agent was still working. */
  readonly browserEndedEarly: boolean;
  /** The browser was killed at the end of its grace, before it finished its files. */
  readonly browserKilledAtGrace: boolean;
  /** The browser's recorder named captures it could not take. */
  readonly browserRecordingFailed: boolean;
  /**
   * The network proxy ended early or badly. Only the network part is
   * short; the rest of the record is whole.
   */
  readonly networkLost: boolean;
  /** The same for the browser: only the browser part is short. */
  readonly browserLost: boolean;
}

export const SESSION_KILLED =
  'The container was killed at the end of its stop grace period, so the ' +
  'agent session files it had not yet copied out are not here.';
export const SESSION_NEVER_COLLECTED =
  "The agent's session was never collected.";
export const NETWORK_KILLED =
  'The network proxy was killed at the end of its stop grace period, so ' +
  'the connections still open then are not recorded.';
export const STATE_READ_NOT_WRITTEN =
  "The product's state after the run could not be read, so it is not here.";
export const BROWSER_ENDED_EARLY =
  "The run's browser stopped before the agent did, so its recording ends early.";
export const BROWSER_SCREENSHOTS_MISSING =
  "Some of the browser's screenshots could not be taken, so they are not here.";
export const BROWSER_KILLED =
  'The browser was killed at the end of its stop grace period, so the end ' +
  'of its recording is not here.';

const NOT_APPLICABLE = { state: 'not_applicable' } as const;

function stateOf(notes: readonly (string | undefined)[]): PartState {
  const said = notes.filter((note) => note !== undefined);
  return said.length === 0
    ? { state: 'complete' }
    : { state: 'incomplete', note: said.join(' ') };
}

/** Each part of the record, with what is known about it (runtime LLD 3.2). */
export function decideParts(
  applies: PartsThatApply,
  observed: RecordObservations,
): RecordParts {
  const lost = observed.problems.length > 0 ? PART_OF_RECORD_LOST : undefined;
  const session = observed.killedBeforeCollecting
    ? SESSION_KILLED
    : observed.sessionNeverCollected
      ? SESSION_NEVER_COLLECTED
      : undefined;
  const network = observed.networkKilledAtGrace ? NETWORK_KILLED : undefined;
  const browser = observed.browserEndedEarly
    ? BROWSER_ENDED_EARLY
    : observed.browserKilledAtGrace
      ? BROWSER_KILLED
      : undefined;
  // An absent session directory on its own is not incompleteness. An agent
  // that writes nothing about its own session simply produced nothing, and
  // recording that as a fault would make every honest run look damaged.
  return {
    stream: stateOf([lost]),
    stderr: stateOf([lost]),
    session: stateOf([session, lost]),
    workspace: stateOf([lost]),
    diff: stateOf([lost]),
    network: stateOf([
      network,
      lost ?? (observed.networkLost ? PART_OF_RECORD_LOST : undefined),
    ]),
    setup: applies.setup ? stateOf([lost]) : NOT_APPLICABLE,
    state_read: applies.state_read
      ? stateOf([
          observed.stateReadNotWritten ? STATE_READ_NOT_WRITTEN : undefined,
          lost,
        ])
      : NOT_APPLICABLE,
    browser: applies.browser
      ? stateOf([
          browser,
          observed.browserRecordingFailed
            ? BROWSER_SCREENSHOTS_MISSING
            : undefined,
          lost ?? (observed.browserLost ? PART_OF_RECORD_LOST : undefined),
        ])
      : NOT_APPLICABLE,
  };
}

/** Every part the run has, with one state; the parts it does not have do not apply. */
export function everyPart(
  applies: PartsThatApply,
  state: PartState,
): RecordParts {
  return {
    stream: state,
    stderr: state,
    session: state,
    workspace: state,
    diff: state,
    network: state,
    setup: applies.setup ? state : NOT_APPLICABLE,
    state_read: applies.state_read ? state : NOT_APPLICABLE,
    browser: applies.browser ? state : NOT_APPLICABLE,
  };
}
