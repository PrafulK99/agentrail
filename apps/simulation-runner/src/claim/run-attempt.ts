import { rm } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';

import { telemetryForProcess } from '@agentrail/telemetry';
import type {
  RecordParts,
  SimulationAssignment,
  SimulationReport,
  SimulationStage,
} from '@agentrail/contracts';

import { executeRun, type RunDependencies } from '../execution/execute-run.js';
import { everyPart, partsThatApply } from '../execution/record-parts.js';
import {
  COULD_NOT_START,
  RunStartError,
  SavedSignInStaleError,
} from '../execution/run-outcome.js';
import type {
  AttemptHooks,
  LoopObserver,
  RunningAttempt,
} from './claim-loop.js';
import { ControlPlaneError, type ControlClient } from './control-client.js';

/**
 * One assignment, from claimed to reported.
 *
 * It owns the three things `executeRun` deliberately does not: whether this
 * attempt can be started at all, how the ending reaches the control plane,
 * and when the run's directory may be deleted.
 */

export interface AttemptDependencies {
  readonly runnerId: string;
  readonly control: ControlClient;
  readonly dependencies: Omit<
    RunDependencies,
    'onStage' | 'abandoned' | 'stopping'
  >;
  readonly observe: LoopObserver;
  /**
   * Removes the files the live log wrote. Absent where the record store
   * cannot delete -- the local folder store -- and the files stay.
   */
  readonly removeLiveFiles:
    ((keys: readonly string[]) => Promise<void>) | undefined;
  /** The wait between tries to deliver an ending, times the try, capped. */
  readonly reportBackoffMs: number;
  /** Cancellable, so an attempt that stops being ours stops waiting. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => Date;
}

export function runAttempt(
  deps: AttemptDependencies,
  assignment: SimulationAssignment,
  hooks: AttemptHooks,
): RunningAttempt {
  const abandoned = new AbortController();
  // This host is stopping. Unlike an attempt whose lease was lost, this one
  // is still ours, so it still stores what it recorded and reports how it
  // ended.
  const stopping = new AbortController();
  // Either one ends the retrying of a report.
  const abandonedOrStopping = AbortSignal.any([
    abandoned.signal,
    stopping.signal,
  ]);
  const stages: Array<{ stage: SimulationStage; enteredAt: string }> = [];

  const attempt = async (): Promise<void> => {
    // Model access now has an expiry, because it is a token rather than a key
    // on this host. An agent started with a credential that dies inside its
    // budget is refused by the gateway partway through and exits non-zero,
    // which is recorded as `agent_failed`: a RESULT, so the run ends there and
    // is never tried again. the run rules forbid recording our own
    // timing as the agent's failure, so this ends the attempt before the agent
    // exists, as something retryable.
    //
    // Checked once, here, before preparation. The credential lives for the
    // budget plus five minutes from the claim, so this catches a clock that
    // is ahead, not a slow preparation: preparation is not bounded, and one
    // longer than five minutes still starts an agent whose credential dies
    // before its budget is up.
    const at = deps.now();
    const credentialDiesAt = new Date(assignment.credentialExpiresAt);
    const needed = assignment.timeBudgetSeconds * 1000;
    if (at.getTime() + needed > credentialDiesAt.getTime()) {
      // `preparing` is entered first, even though nothing is prepared: the
      // stage is how the failing one is named, and the schema derives it as
      // the last stage entered before the end.
      hooks.onStage('preparing', at);
      deps.observe.problem(
        {
          message: 'the run could not start',
          runId: assignment.runId,
          executionId: assignment.executionId,
        },
        new RunStartError(
          `checking the run's credential failed: the run needs ${String(assignment.timeBudgetSeconds)}s but its credential expires at ${credentialDiesAt.toISOString()}, so the agent would be cut off mid-run`,
        ),
      );
      await deliver(deps, assignment, abandonedOrStopping, {
        runnerId: deps.runnerId,
        executionId: assignment.executionId,
        ending: 'could_not_start',
        endingCause: COULD_NOT_START,
        endedAt: at.toISOString(),
        stages: [{ stage: 'preparing', enteredAt: at.toISOString() }],
        artifacts: [],
        parts: everyPart(partsThatApply(assignment), { state: 'complete' }),
        ...hostCapacity(),
      });
      return;
    }

    const result = await executeRun(
      {
        ...deps.dependencies,
        abandoned: abandoned.signal,
        stopping: stopping.signal,
        onStage: (stage, at) => {
          stages.push({ stage, enteredAt: at.toISOString() });
          hooks.onStage(stage, at);
        },
      },
      {
        runId: assignment.runId,
        executionId: assignment.executionId,
        promptText: assignment.promptText,
        image: assignment.image,
        model: assignment.model,
        // Verbatim. The runner does not know which of these is a credential,
        // which is an address, or which agent reads them.
        environment: assignment.environment,
        gateway: assignment.gateway,
        repository: assignment.repository,
        timeBudgetSeconds: assignment.timeBudgetSeconds,
        recordPrefix: assignment.recordPrefix,
        livePrefix: assignment.livePrefix,
        overlayKey: assignment.overlayKey,
        mcpConfig: assignment.mcpConfig,
        browserSetup: assignment.browserSetup,
        // Handed to the proxy container whole, never read here.
        proxy: assignment.proxy,
        secretValues: assignment.secretValues,
      },
    );

    for (const note of result.imageNotes) {
      deps.observe.event({
        message: 'the image reported something about the run',
        executionId: assignment.executionId,
        note,
      });
    }
    // What went wrong on our side, in its own words: the reason behind an
    // ending of ours, what the record lost. The ending and the note say it
    // in a sentence for the customer; this is the one place it is kept.
    for (const failure of result.failures) {
      // Stale saved sign-ins are auto-renewed by the API (`clearStaleSignIn`),
      // so log them as an event rather than paging Sentry as an error.
      if (failure instanceof SavedSignInStaleError) {
        deps.observe.event({
          message: 'saved sign-in was stale; handing off to API for renewal',
          runId: assignment.runId,
          executionId: assignment.executionId,
          note: failure.message,
        });
        continue;
      }
      deps.observe.problem(
        {
          message: 'the run went wrong on our side',
          runId: assignment.runId,
          executionId: assignment.executionId,
        },
        failure,
      );
    }

    // Nothing is sent for an attempt that stopped being ours. The control
    // plane has already given the run to somebody else, and a report would be
    // refused; saying so again adds a line and changes nothing.
    //
    // The directory goes only when nothing of this attempt reached storage.
    // `executeRun` stops collecting the moment the lease moves on, but the
    // abort can land inside the upload itself, and whatever went out before it
    // did is sitting under a prefix no row points at. The local copy is then
    // the only way to see what those objects were -- the same rule the report
    // path applies below, for the same reason.
    if (abandoned.signal.aborted) {
      if (result.artifacts.length === 0) {
        await forget(deps, result.workspace?.root, assignment);
      }
      return;
    }

    const accepted = await deliver(deps, assignment, abandonedOrStopping, {
      runnerId: deps.runnerId,
      executionId: assignment.executionId,
      ending: result.outcome.ending,
      endingCause: result.outcome.cause,
      endedAt: deps.now().toISOString(),
      stages,
      ...(result.repositoryCommit === undefined
        ? {}
        : { repositoryCommit: result.repositoryCommit }),
      ...(result.agentReportedVersion === undefined
        ? {}
        : { agentReportedVersion: result.agentReportedVersion }),
      artifacts: result.artifacts.map((artifact) => ({
        kind: artifact.kind,
        storageKey: artifact.storageKey,
        byteCount: artifact.byteCount.toString(),
        sha256: artifact.sha256,
      })),
      parts: result.parts,
      ...hostCapacity(),
    });

    // The directory is the only copy of the evidence until it is stored and
    // something points at it. Deleting it after a record that went wrong, or
    // after an ending nobody accepted, would lose the one thing left to look
    // at -- so it is kept, and the host filling up is the visible cost of a
    // problem that is already visible.
    if (accepted && recordIsWhole(result.parts)) {
      await forget(deps, result.workspace?.root, assignment);
    }
    // The ending is taken and the record stored, so the run is read from its
    // record from now on and its live log is nobody's to read. Removed only
    // then: before it, a reader may still be following the run.
    if (accepted) await removeLive(deps, result.liveFiles, assignment);
  };

  // One trace per attempt, so its calls to the control plane are its spans
  // and continue it in the API.
  const finished = telemetryForProcess().span(
    {
      name: 'run attempt',
      op: 'simulation.run',
      forceTransaction: true,
      attributes: {
        simulation_run_id: assignment.runId,
        execution_id: assignment.executionId,
      },
    },
    () => attempt(),
  );

  return {
    finished,
    abandon: (reason) => {
      (reason === 'stopping' ? stopping : abandoned).abort();
    },
  };
}

/**
 * How far the wait between two tries grows: one backoff more per try, up to
 * three -- 2, 4 and 6 s with the default backoff, then 6 s for as long as it
 * takes. A control plane that comes back should hear the ending within
 * seconds, not after a wait that grew for as long as it was away.
 */
export const LONGEST_WAIT_IN_BACKOFFS = 3;

/**
 * Delivers the ending, until it is taken or refused or the attempt is
 * abandoned.
 *
 * A refusal is not retried: `lost` means the run belongs to another attempt
 * and will never accept this one, and a 4xx is an answer about this report
 * that the same report gets every time. Being unable to ask -- no connection,
 * no answer in time, a 5xx -- is asked again until the ending is taken or the
 * attempt is abandoned: a heartbeat answered `lost`, or this host ran out of
 * shutdown budget. Giving up any sooner ran a finished agent twice: the
 * attempt settled, its heartbeat stopped with it, the lease that was still
 * alive lapsed, and the sweep put the run back in the queue.
 *
 * The first try is made whatever the signal says. An attempt this host is
 * stopping is still ours, and its report is the one chance it has to be
 * heard.
 */
async function deliver(
  deps: AttemptDependencies,
  assignment: SimulationAssignment,
  abandoned: AbortSignal,
  report: SimulationReport,
): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const outcome = await deps.control.report(report);
      deps.observe.event({
        message: 'reported how the run ended',
        runId: assignment.runId,
        executionId: assignment.executionId,
        ending: report.ending,
        outcome: outcome.kind,
      });
      return outcome.kind !== 'lost';
    } catch (error: unknown) {
      const ids = {
        runId: assignment.runId,
        executionId: assignment.executionId,
        attempt,
      };
      if (error instanceof ControlPlaneError && error.refused) {
        deps.observe.problem(
          { message: 'the control plane refused the ending', ...ids },
          error,
        );
        return false;
      }
      deps.observe.retrying(
        { message: 'could not deliver the ending', ...ids },
        error,
      );
      await deps.wait(
        deps.reportBackoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        abandoned,
      );
      if (abandoned.aborted) {
        deps.observe.problem(
          { message: 'gave up delivering the ending', ...ids },
          error,
        );
        return false;
      }
    }
  }
}

async function removeLive(
  deps: AttemptDependencies,
  keys: readonly string[],
  assignment: SimulationAssignment,
): Promise<void> {
  if (deps.removeLiveFiles === undefined || keys.length === 0) return;
  try {
    await deps.removeLiveFiles(keys);
  } catch (error: unknown) {
    // The live folder's expiry rule removes them later; nothing here changes
    // how the run ended.
    deps.observe.problem(
      {
        message: 'could not remove the live log',
        runId: assignment.runId,
        executionId: assignment.executionId,
      },
      error,
    );
  }
}

async function forget(
  deps: AttemptDependencies,
  root: string | undefined,
  assignment: SimulationAssignment,
): Promise<void> {
  if (root === undefined) return;
  try {
    await rm(root, { recursive: true, force: true });
  } catch (error: unknown) {
    // Housekeeping never changes an outcome, and a directory that will not go
    // away is a host filling up, which nobody discovers from an ending.
    deps.observe.problem(
      {
        message: 'could not delete the run directory',
        runId: assignment.runId,
        executionId: assignment.executionId,
        root,
      },
      error,
    );
  }
}

/** What this host has, reported with each ending and hashed into the setup's fingerprint. */
function hostCapacity(): { cpus: number; memoryBytes: string } {
  return { cpus: cpus().length, memoryBytes: totalmem().toString() };
}

function recordIsWhole(parts: RecordParts): boolean {
  return Object.values(parts).every((part) => part.state !== 'incomplete');
}
