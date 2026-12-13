import type {
  SimulationInspectionAssignment,
  SimulationAssignment,
  SimulationPreparationAssignment,
  SimulationProbeAssignment,
  SimulationStage,
} from '@agentrail/contracts';

import { ControlPlaneError, type ControlClient } from './control-client.js';

/**
 * Ask for work, do it, report it once, ask again.
 *
 * Work is of four kinds, handed out by one claim: runs, preparations --
 * building a repository's prepared image -- install probes, which read a
 * CLI release's help (runtime LLD 11), and connector inspections, which read
 * a plugin's MCP server signed in (runtime LLD 26). Each takes a slot of the same
 * capacity, because each is a container's worth of this host, and each is
 * held under a lease that a heartbeat keeps alive.
 *
 * **Nothing assigns work to this host.** It says how much room it has and
 * takes what it is given, which is why a second host costs nothing: the
 * control plane never learns one exists.
 *
 * **A fault in one run cannot reach another.** Each run is its own error
 * boundary, and the loop's own promise is never rejected by one. This is not a
 * convention: a per-run fault that rejected the loop's work promise would stop
 * the process and take every concurrent run with it. It has a test.
 */

export interface RunningAttempt {
  /** Resolves when the attempt has ended and been reported, however it went. */
  readonly finished: Promise<void>;
  /**
   * Stop the container, for one of two reasons that end an attempt
   * differently. `lost`: the lease moved on, so nothing more of the attempt
   * is kept or sent. `stopping`: the shutdown budget ran out while the
   * attempt is still ours, so what it recorded is stored and the run is
   * reported `interrupted`, to be tried again. A preparation stops either
   * way and sends nothing: an unfinished build is nothing to record, and the
   * lease lapsing returns it to the queue.
   */
  abandon(reason: 'lost' | 'stopping'): void;
}

export interface ClaimLoopDependencies {
  readonly runnerId: string;
  /** This machine's public address, or null where it could not be read. */
  readonly egressAddress: string | null;
  /** How many containers this host runs at once. */
  readonly concurrency: number;
  /** A fraction of the lease, so a slow call still leaves room for another. */
  readonly heartbeatMs: number;
  /** How long to wait when the control plane had nothing. */
  readonly idlePollMs: number;
  readonly control: ControlClient;
  /**
   * Runs one attempt. Injected so the loop can be exercised without Docker:
   * every property this file is responsible for is about ordering and
   * isolation, not about containers.
   */
  readonly attempt: (
    assignment: SimulationAssignment,
    hooks: AttemptHooks,
  ) => RunningAttempt;
  /** Prepares one repository. Injected for the same reason. */
  readonly prepare: (
    preparation: SimulationPreparationAssignment,
  ) => RunningAttempt;
  /** Runs one install probe (runtime LLD 11). Injected for the same reason. */
  readonly probe: (probe: SimulationProbeAssignment) => RunningAttempt;
  /**
   * Runs one connector inspection (runtime LLD 26); absent on a host with no
   * browser image, which then never asks for one.
   */
  readonly inspect:
    | ((inspection: SimulationInspectionAssignment) => RunningAttempt)
    | undefined;
  readonly observe: LoopObserver;
  /** Cancellable, so shutdown does not wait out an idle poll. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface AttemptHooks {
  /**
   * Called the moment a stage is entered, so the value reaches the control
   * plane immediately rather than at the next beat. An attempt shorter than
   * one heartbeat interval would otherwise record no stages at all.
   */
  readonly onStage: (stage: SimulationStage, at: Date) => void;
}

export interface LoopObserver {
  /** Something happened that is worth a line: claimed, ended, reported. */
  event(event: Record<string, unknown> & { readonly message: string }): void;
  /**
   * Something went wrong that nothing will try again. Never silent, never
   * changes an outcome, and reported every time with the ids in `problem`.
   */
  problem(
    problem: Record<string, unknown> & { readonly message: string },
    error: unknown,
  ): void;
  /** Something went wrong that is being tried again. Seen, not reported. */
  retrying(
    problem: Record<string, unknown> & { readonly message: string },
    error: unknown,
  ): void;
}

export interface ClaimLoop {
  /** Resolves when the loop has stopped and every attempt has drained. */
  readonly stopped: Promise<void>;
  /** Stop asking for work. In-flight attempts keep going. */
  stopClaiming(): void;
  /**
   * Stop every container now. Used when the shutdown budget runs out: each
   * attempt still stores what it recorded and reports before it settles.
   */
  abandonAll(): void;
}

const SLOT_CLAIM_ATTEMPTS = 3;

export function startClaimLoop(
  deps: ClaimLoopDependencies,
  exitWhenEmpty = false,
): ClaimLoop & { readonly exhausted: boolean } {
  const claiming = new AbortController();
  let exhausted = false;
  const inFlight = new Map<string, RunningAttempt>();
  const concurrency = exitWhenEmpty ? 1 : deps.concurrency;
  let forced = false;

  const claimOnce = async (): Promise<number | undefined> => {
    const room = concurrency - inFlight.size;
    if (room <= 0) return undefined;

    const claimed = await deps.control.claim({
      runnerId: deps.runnerId,
      capacity: room,
      egressAddress: deps.egressAddress,
      canInspect: deps.inspect !== undefined,
    });
    const { assignments, preparations, probes } = claimed;
    const inspections = claimed.inspections ?? [];
    // Re-checked after the await, because a claim can be in flight for as long
    // as the request timeout allows and `stopClaiming` does not cancel it.
    // Starting work here would begin runs after this host decided to stop, and
    // each would have to wait out a lease expiry before another host could
    // take it.
    if (claiming.signal.aborted && !exitWhenEmpty) return undefined;
    // The control plane answers what it answers; the ceiling this host runs
    // under is this host's. Anything past the room asked for is left for the
    // lease to return rather than started beyond capacity. Preparations take
    // the room first, as the control plane lists them first: a run can only be
    // launched from a repository that has an image, so a build waiting behind
    // runs holds up every launch after it.
    // Probes next, in the control plane's order too: a Brand Vault research
    // waits on each.
    const startable = preparations.slice(0, room);
    for (const preparation of startable) prepare(preparation);
    const probing = probes.slice(0, room - startable.length);
    for (const one of probing) probe(one);
    // Inspections next, in the control plane's order: a person is waiting.
    const inspecting = inspections.slice(
      0,
      room - startable.length - probing.length,
    );
    for (const one of inspecting) inspect(one);
    for (const assignment of assignments.slice(
      0,
      room - startable.length - probing.length - inspecting.length,
    )) {
      start(assignment);
    }
    return (
      assignments.length +
      preparations.length +
      probes.length +
      inspections.length
    );
  };

  // The guarded chain for each attempt: `finished` with its failure already
  // absorbed. Draining awaits THESE, never the raw promises -- `.catch()`
  // returns a new promise and does not make the original resolve, so awaiting
  // the originals would let one attempt's rejection abort the drain and take
  // every other in-flight run's container with it. That is the fault this
  // whole file exists to prevent, one level up.
  const settled = new Map<string, Promise<void>>();

  /**
   * One attempt of either kind, under its own error boundary, keyed by the
   * id its lease is held under.
   */
  const track = (
    id: string,
    running: RunningAttempt,
    beat: { stop: () => void },
    names: Record<string, string>,
  ): void => {
    const guarded = running.finished
      .catch((error: unknown) => {
        // An attempt is supposed to absorb its own failures and report an
        // ending. One that throws anyway is a defect, not a reason to stop
        // the host: it is recorded, this attempt is dropped, and the lease
        // expiring returns it to the queue.
        deps.observe.problem(
          {
            message: 'an attempt failed outside its own error handling',
            ...names,
          },
          error,
        );
      })
      .finally(() => {
        beat.stop();
        inFlight.delete(id);
        settled.delete(id);
      });
    settled.set(id, guarded);
    if (forced) running.abandon('stopping');
  };

  const start = (assignment: SimulationAssignment): void => {
    const beat = heartbeat(deps, assignment, () => {
      // The run belongs to someone else now. Stopping the container is what
      // keeps two hosts from spending a provider's money on one run.
      inFlight.get(assignment.executionId)?.abandon('lost');
    });

    const running = deps.attempt(assignment, { onStage: beat.now });
    inFlight.set(assignment.executionId, running);
    deps.observe.event({
      message: 'claimed a run',
      runId: assignment.runId,
      executionId: assignment.executionId,
    });
    track(assignment.executionId, running, beat, {
      runId: assignment.runId,
      executionId: assignment.executionId,
    });
  };

  const prepare = (preparation: SimulationPreparationAssignment): void => {
    const beat = preparationHeartbeat(deps, preparation, () => {
      // Another host is building it now. Stopping is what keeps two hosts
      // from pushing two images of one preparation.
      inFlight.get(preparation.preparationId)?.abandon('lost');
    });

    const running = deps.prepare(preparation);
    inFlight.set(preparation.preparationId, running);
    deps.observe.event({
      message: 'claimed a preparation',
      preparationId: preparation.preparationId,
    });
    track(preparation.preparationId, running, beat, {
      preparationId: preparation.preparationId,
    });
  };

  const probe = (assignment: SimulationProbeAssignment): void => {
    const beat = probeHeartbeat(deps, assignment, () => {
      // Another host has it now, or the sweep ended it.
      inFlight.get(assignment.probeId)?.abandon('lost');
    });

    const running = deps.probe(assignment);
    inFlight.set(assignment.probeId, running);
    deps.observe.event({
      message: 'claimed a probe',
      probeId: assignment.probeId,
    });
    track(assignment.probeId, running, beat, { probeId: assignment.probeId });
  };

  const inspect = (assignment: SimulationInspectionAssignment): void => {
    // Never handed one without asking: a claim says whether it can.
    if (!deps.inspect) {
      deps.observe.problem(
        {
          message:
            'the control plane handed an inspection to a host that runs none',
          inspectionId: assignment.inspectionId,
        },
        new UnexpectedInspectionError(assignment.inspectionId),
      );
      return;
    }
    const beat = inspectionHeartbeat(deps, assignment, () => {
      inFlight.get(assignment.inspectionId)?.abandon('lost');
    });
    const running = deps.inspect(assignment);
    inFlight.set(assignment.inspectionId, running);
    deps.observe.event({
      message: 'claimed an inspection',
      inspectionId: assignment.inspectionId,
    });
    track(assignment.inspectionId, running, beat, {
      inspectionId: assignment.inspectionId,
    });
  };

  const stopped = (async () => {
    let failures = 0;
    let lastFailure: unknown;
    while (!claiming.signal.aborted) {
      let claimed: number | undefined;
      try {
        claimed = await claimOnce();
        failures = 0;
      } catch (error: unknown) {
        failures += 1;
        lastFailure = error;
        if (exitWhenEmpty) {
          if (failures >= SLOT_CLAIM_ATTEMPTS) throw error;
          deps.observe.retrying({ message: 'could not claim work' }, error);
        } else {
          deps.observe.problem({ message: 'could not claim work' }, error);
        }
      }
      if (exitWhenEmpty) {
        if (claimed === 0) {
          exhausted = true;
          break;
        }
        if (settled.size > 0) {
          await Promise.all([...settled.values()]);
          continue;
        }
      }
      // An idle service, or a failed claim, waits before asking again.
      if (!claimed) await deps.wait(deps.idlePollMs, claiming.signal);
    }
    // An idle retry interrupted by shutdown still has no answer from the API.
    if (exitWhenEmpty && failures > 0)
      throw new UnansweredSimulationClaimError(lastFailure);
    // Every in-flight attempt finishes writing and reporting its ending.
    await Promise.all([...settled.values()]);
  })();

  return {
    stopped,
    get exhausted() {
      return exhausted;
    },
    stopClaiming: () => {
      claiming.abort();
    },
    abandonAll: () => {
      forced = true;
      for (const running of inFlight.values()) running.abandon('stopping');
    },
  };
}

class UnansweredSimulationClaimError extends Error {
  override readonly name = 'UnansweredSimulationClaimError';

  constructor(cause: unknown) {
    super('the slot stopped with an unanswered simulation claim', { cause });
  }
}

/**
 * Says this host is still working, on a timer and on every stage change.
 *
 * A heartbeat that fails is not a lost lease: the control plane may simply be
 * unreachable for a moment, and the next beat will say the same thing. Only an
 * answer saying the lease moved on ends the attempt, because only that answer
 * means somebody else is running it.
 */
function heartbeat(
  deps: Pick<
    ClaimLoopDependencies,
    'runnerId' | 'control' | 'heartbeatMs' | 'observe'
  >,
  assignment: SimulationAssignment,
  onLost: () => void,
): { now: (stage: SimulationStage, at: Date) => void; stop: () => void } {
  let current: { stage: SimulationStage; at: Date } | undefined;
  let stopped = false;

  const beat = (): void => {
    const stage = current;
    if (stopped || !stage) return;
    void deps.control
      .heartbeat({
        runnerId: deps.runnerId,
        executionId: assignment.executionId,
        stage: stage.stage,
        enteredAt: stage.at.toISOString(),
      })
      .then((lease) => {
        if (lease.kind === 'lost' && !stopped) {
          deps.observe.event({
            message: 'the lease moved on, so this attempt was abandoned',
            runId: assignment.runId,
            executionId: assignment.executionId,
          });
          onLost();
        }
      })
      .catch((error: unknown) => {
        missedBeat(deps.observe, error, {
          runId: assignment.runId,
          executionId: assignment.executionId,
        });
      });
  };

  const timer = setInterval(beat, deps.heartbeatMs);
  // The host should not be held open by a heartbeat.
  timer.unref();

  return {
    now: (stage, at) => {
      current = { stage, at };
      beat();
    },
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * Says this host is still preparing, on a timer. A preparation has no stages
 * to report, so there is nothing to say sooner; the first beat comes a third
 * of the way into the lease, which is what the timer is set to.
 *
 * As with a run, only an answer that the lease moved on stops it.
 */
function preparationHeartbeat(
  deps: Pick<
    ClaimLoopDependencies,
    'runnerId' | 'control' | 'heartbeatMs' | 'observe'
  >,
  preparation: SimulationPreparationAssignment,
  onLost: () => void,
): { stop: () => void } {
  let stopped = false;

  const timer = setInterval(() => {
    void deps.control
      .preparationHeartbeat({
        runnerId: deps.runnerId,
        preparationId: preparation.preparationId,
      })
      .then((lease) => {
        if (lease.kind === 'lost' && !stopped) {
          deps.observe.event({
            message: 'the lease moved on, so this preparation was abandoned',
            preparationId: preparation.preparationId,
          });
          onLost();
        }
      })
      .catch((error: unknown) => {
        missedBeat(deps.observe, error, {
          preparationId: preparation.preparationId,
        });
      });
  }, deps.heartbeatMs);
  // The host should not be held open by a heartbeat.
  timer.unref();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/** Says this host is still probing, on a timer, as a preparation does. */
function probeHeartbeat(
  deps: Pick<
    ClaimLoopDependencies,
    'runnerId' | 'control' | 'heartbeatMs' | 'observe'
  >,
  probe: SimulationProbeAssignment,
  onLost: () => void,
): { stop: () => void } {
  let stopped = false;

  const timer = setInterval(() => {
    void deps.control
      .probeHeartbeat({ runnerId: deps.runnerId, probeId: probe.probeId })
      .then((lease) => {
        if (lease.kind === 'lost' && !stopped) {
          deps.observe.event({
            message: 'the lease moved on, so this probe was abandoned',
            probeId: probe.probeId,
          });
          onLost();
        }
      })
      .catch((error: unknown) => {
        missedBeat(deps.observe, error, { probeId: probe.probeId });
      });
  }, deps.heartbeatMs);
  // The host should not be held open by a heartbeat.
  timer.unref();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/** Says this host is still inspecting, on a timer, as a probe does. */
function inspectionHeartbeat(
  deps: Pick<
    ClaimLoopDependencies,
    'runnerId' | 'control' | 'heartbeatMs' | 'observe'
  >,
  inspection: SimulationInspectionAssignment,
  onLost: () => void,
): { stop: () => void } {
  let stopped = false;
  const ids = { inspectionId: inspection.inspectionId };
  const timer = setInterval(() => {
    void deps.control
      .inspectionHeartbeat({ runnerId: deps.runnerId, ...ids })
      .then((lease) => {
        if (lease.kind === 'lost' && !stopped) {
          deps.observe.event({
            message: 'the lease moved on, so this inspection was abandoned',
            ...ids,
          });
          onLost();
        }
      })
      .catch((error: unknown) => {
        missedBeat(deps.observe, error, ids);
      });
  }, deps.heartbeatMs);
  // The host should not be held open by a heartbeat.
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/** An inspection handed to a host that did not ask for one: the control plane's bug. */
export class UnexpectedInspectionError extends Error {
  override readonly name = 'UnexpectedInspectionError';

  constructor(inspectionId: string) {
    super(`inspection ${inspectionId} was handed to a host that runs none`);
  }
}

/**
 * A beat that failed. The next beat asks again, so one the control plane
 * could not answer is a retry; one it refused -- a 4xx, which the same beat
 * gets every time -- is reported.
 */
function missedBeat(
  observe: LoopObserver,
  error: unknown,
  ids: Record<string, string>,
): void {
  if (error instanceof ControlPlaneError && error.refused) {
    observe.problem(
      { message: 'the control plane refused a heartbeat', ...ids },
      error,
    );
    return;
  }
  observe.retrying(
    { message: 'a heartbeat did not reach the control plane', ...ids },
    error,
  );
}
