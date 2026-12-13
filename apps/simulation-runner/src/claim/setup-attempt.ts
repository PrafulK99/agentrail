import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { telemetryForProcess } from '@agentrail/telemetry';
import type {
  SdkSetupAssignment,
  SdkSetupRunnerReport,
} from '@agentrail/contracts';
import { SIMULATION_RUN_TOKEN_PREFIX } from '@agentrail/simulation-tokens';

import {
  executeSetup,
  SetupStartError,
  type SetupDependencies,
  type SetupEnding,
} from '../setup/execute-setup.js';
import type { LoopObserver, RunningAttempt } from './claim-loop.js';
import { ControlPlaneError } from './control-client.js';
import { LONGEST_WAIT_IN_BACKOFFS } from './run-attempt.js';
import type { SetupControlClient } from './setup-control-client.js';

/**
 * One SDK setup attempt, from claimed to reported: the setup pool's only
 * kind of work. Ported from #514's `claim/setup-attempt.ts` (`d67be476d`),
 * for one repository and one attempt.
 *
 * It runs through `executeSetup`, and differs from a run where a customer's
 * private code makes it differ. A run keeps its folder when its record went
 * wrong, because that folder is the only copy of the evidence; this one's is
 * a company's source code, so it goes every time, however the attempt ended.
 * An attempt whose lease moved on sends nothing: the API has ended it or
 * given it to another runner.
 */
export interface SetupAttemptDependencies {
  readonly runnerId: string;
  readonly control: SetupControlClient;
  readonly setup: Omit<SetupDependencies, 'abandoned' | 'stopping'>;
  readonly observe: LoopObserver;
  /** The wait between tries to deliver an ending, times the try, capped. */
  readonly reportBackoffMs: number;
  /** Cancellable, so an attempt that stops being ours stops waiting. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => Date;
}

export function setupAttempt(
  deps: SetupAttemptDependencies,
  assignment: SdkSetupAssignment,
): RunningAttempt {
  const { attemptId } = assignment;
  const abandoned = new AbortController();
  const stopping = new AbortController();
  const abandonedOrStopping = AbortSignal.any([
    abandoned.signal,
    stopping.signal,
  ]);

  const run = async (): Promise<SetupEnding | undefined> => {
    // As for a run: a credential that dies inside the agent's time would be
    // refused part-way, and read as the agent stopping. A clock that is
    // ahead is caught here, before the clone, and is ours.
    const at = deps.now();
    const credentialExpiresAt = new Date(assignment.credentialExpiresAt);
    if (
      at.getTime() + assignment.timeBudgetSeconds * 1000 >
      credentialExpiresAt.getTime()
    ) {
      deps.observe.problem(
        { message: 'the setup attempt could not start', attemptId },
        new SetupStartError(
          `checking the attempt's credential failed: it needs ${String(assignment.timeBudgetSeconds)}s and its credential expires at ${credentialExpiresAt.toISOString()}`,
        ),
      );
      // Never cloned, so the read token goes now.
      await deps.setup.revokeCloneToken(assignment.clone);
      return { ending: 'could_not_start' };
    }

    const result = await executeSetup(
      {
        ...deps.setup,
        abandoned: abandoned.signal,
        stopping: stopping.signal,
      },
      {
        attemptId,
        clone: assignment.clone,
        instructions: assignment.instructions,
        allowedHosts: assignment.allowedHosts,
        image: assignment.image,
        model: assignment.model,
        // Verbatim, as for a run. Only the run token in it is told apart,
        // by its own prefix, so no stored byte holds it.
        environment: assignment.environment,
        gateway: assignment.gateway,
        timeBudgetSeconds: assignment.timeBudgetSeconds,
        credentialExpiresAt,
        recordPrefix: assignment.recordPrefix,
        secretValues: Object.values(assignment.environment).filter((value) =>
          value.startsWith(SIMULATION_RUN_TOKEN_PREFIX),
        ),
      },
    );
    for (const note of result.notes) {
      deps.observe.event({
        message: 'the setup left something that is not used',
        attemptId,
        note,
      });
    }
    // What went wrong on our side, in its own words: the API stores only
    // the ending's sentence, so this is the one place it is kept.
    for (const failure of result.failures) {
      deps.observe.problem(
        { message: 'the setup attempt went wrong on our side', attemptId },
        failure,
      );
    }
    return result.ending;
  };

  const attempt = async (): Promise<void> => {
    try {
      const ending = await run();
      if (ending === undefined || abandoned.signal.aborted) return;
      await deliver(deps, attemptId, abandonedOrStopping, {
        runnerId: deps.runnerId,
        attemptId,
        endedAt: deps.now().toISOString(),
        ...ending,
      });
    } finally {
      await forget(deps, assignment);
    }
  };

  // One trace per attempt, so its calls to the control plane are its spans.
  const finished = telemetryForProcess().span(
    {
      name: 'sdk setup attempt',
      op: 'sdk_setup.attempt',
      forceTransaction: true,
      attributes: { sdk_setup_attempt_id: attemptId },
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
 * As a run's ending: tried until it is taken or refused, or the attempt is
 * no longer this host's, because giving up early would leave a finished
 * attempt to lapse as though its host had died. A repeat is safe: the API
 * answers one for an attempt it already has with `replayed`.
 */
async function deliver(
  deps: SetupAttemptDependencies,
  attemptId: string,
  abandoned: AbortSignal,
  report: SdkSetupRunnerReport,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // One try after another, never two at once.
      const outcome = await deps.control.report(report);
      deps.observe.event({
        message: 'reported how the setup attempt ended',
        attemptId,
        ending: report.ending,
        outcome: outcome.kind,
      });
      return;
    } catch (error: unknown) {
      if (error instanceof ControlPlaneError && error.refused) {
        deps.observe.problem(
          {
            message: 'the control plane refused the ending',
            attemptId,
            attempt,
          },
          error,
        );
        return;
      }
      deps.observe.retrying(
        { message: 'could not deliver the ending', attemptId, attempt },
        error,
      );
      await deps.wait(
        deps.reportBackoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        abandoned,
      );
      if (abandoned.aborted) {
        deps.observe.problem(
          { message: 'gave up delivering the ending', attemptId, attempt },
          error,
        );
        return;
      }
    }
  }
}

/**
 * By its known path, never by what the attempt returned: one that threw
 * returns nothing, and by then its folder may hold the clone.
 */
async function forget(
  deps: SetupAttemptDependencies,
  { attemptId, image }: SdkSetupAssignment,
): Promise<void> {
  const root = join(deps.setup.setupRoot, attemptId);
  try {
    await rm(root, { recursive: true, force: true }).catch(
      async (error: unknown) => {
        if (
          !(error instanceof Error) ||
          !('code' in error) ||
          (error.code !== 'EACCES' && error.code !== 'EPERM')
        )
          throw error;
        await deps.setup.setupContainers.emptyFolder({
          name: `argus-run-setup-${attemptId}-cleanup`,
          image,
          folder: root,
        });
        await rm(root, { recursive: true, force: true });
      },
    );
  } catch (error: unknown) {
    // A company's code left on this disk is something someone must hear
    // about, and it still does not change how the attempt ended. The next
    // runner start removes what is left.
    deps.observe.problem(
      { message: 'could not delete the setup folder', attemptId, root },
      error,
    );
  }
}
