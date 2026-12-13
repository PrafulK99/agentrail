import type {
  SimulationProbeAssignment,
  SimulationProbeReport,
} from '@agentrail/contracts';

import {
  PROBE_COULD_NOT_RUN,
  runProbe,
  type ProbeDependencies,
} from '../probe/run-probe.js';
import type { LoopObserver, RunningAttempt } from './claim-loop.js';
import { ControlPlaneError, type ControlClient } from './control-client.js';
import { LONGEST_WAIT_IN_BACKOFFS } from './run-attempt.js';

/**
 * One install probe, from claimed to reported (runtime LLD 11), as
 * `preparation-attempt.ts` is one preparation: lost or stopping, it is cut
 * short and nothing is sent, and the lease lapsing ends it through the sweep.
 */

export interface ProbeAttemptDependencies {
  readonly runnerId: string;
  readonly control: ControlClient;
  readonly probe: ProbeDependencies;
  readonly observe: LoopObserver;
  /** The run report's backoff: a probe's report is retried the same way. */
  readonly reportBackoffMs: number;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

export function probeAttempt(
  deps: ProbeAttemptDependencies,
  probe: SimulationProbeAssignment,
): RunningAttempt {
  const abandoned = new AbortController();
  const { probeId } = probe;

  const finished = (async () => {
    const result = await runProbe(deps.probe, probe, abandoned.signal);
    const base = { runnerId: deps.runnerId, probeId };
    switch (result.kind) {
      case 'probed':
        await deliver(deps, abandoned.signal, {
          ...base,
          outcome: 'probed',
          outputs: [...result.outputs],
        });
        return;
      case 'failed':
        await deliver(deps, abandoned.signal, {
          ...base,
          outcome: 'failed',
          cause: result.cause,
        });
        return;
      case 'could-not-run':
        // Docker's own words are logged and reported here; the Brand Vault
        // reads only that the probe could not run.
        deps.observe.problem(
          { message: 'the probe could not run', probeId },
          result.failure,
        );
        await deliver(deps, abandoned.signal, {
          ...base,
          outcome: 'failed',
          cause: PROBE_COULD_NOT_RUN,
        });
        return;
      case 'abandoned':
        deps.observe.event({
          message: 'the probe stopped being ours, so nothing was sent',
          probeId,
        });
        return;
    }
  })();

  return {
    finished,
    abandon: () => {
      abandoned.abort();
    },
  };
}

/** Delivers how the probe ended until it is taken, refused or abandoned. */
async function deliver(
  deps: ProbeAttemptDependencies,
  abandoned: AbortSignal,
  report: SimulationProbeReport,
): Promise<void> {
  const { probeId } = report;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const answer = await deps.control.probeReport(report);
      deps.observe.event({
        message: 'reported how the probe ended',
        probeId,
        outcome: report.outcome,
        answer: answer.kind,
      });
      return;
    } catch (error: unknown) {
      const ids = { probeId, attempt };
      if (error instanceof ControlPlaneError && error.refused) {
        deps.observe.problem(
          { message: 'the control plane refused how the probe ended', ...ids },
          error,
        );
        return;
      }
      deps.observe.retrying(
        { message: 'could not deliver how the probe ended', ...ids },
        error,
      );
      await deps.wait(
        deps.reportBackoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        abandoned,
      );
      if (abandoned.aborted) {
        deps.observe.problem(
          { message: 'gave up delivering how the probe ended', ...ids },
          error,
        );
        return;
      }
    }
  }
}
