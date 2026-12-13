import type {
  SimulationInspectionAssignment,
  SimulationInspectionReport,
} from '@agentrail/contracts';

import {
  runInspection,
  type InspectionDependencies,
  type InspectionReading,
} from '../inspect/run-inspection.js';
import type { LoopObserver, RunningAttempt } from './claim-loop.js';
import { ControlPlaneError, type ControlClient } from './control-client.js';
import { LONGEST_WAIT_IN_BACKOFFS } from './run-attempt.js';

/**
 * One connector inspection, from claimed to reported (runtime LLD 26), as
 * `probe-attempt.ts` is one probe: lost or stopping, it is cut short and
 * nothing is sent, and the lease lapsing ends it through the sweep.
 *
 * The assignment holds the test account's password, so it is never logged;
 * neither is anything the inspection minted from it.
 */

export interface InspectionAttemptDependencies {
  readonly runnerId: string;
  readonly control: ControlClient;
  readonly inspect: Omit<InspectionDependencies, 'event' | 'problem'>;
  readonly observe: LoopObserver;
  /** The run report's backoff: an inspection's report is retried the same way. */
  readonly reportBackoffMs: number;
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * What is reported when the inspection threw rather than ending: nothing it
 * read reached here.
 */
const NOTHING_READ: Omit<InspectionReading, 'outcome'> = {
  challenge: null,
  metadata: [],
  registration: null,
  registeredClient: null,
  mcp: null,
  pages: [],
};

export function inspectionAttempt(
  deps: InspectionAttemptDependencies,
  assignment: SimulationInspectionAssignment,
): RunningAttempt {
  const abandoned = new AbortController();
  const { inspectionId } = assignment;
  const base = { runnerId: deps.runnerId, inspectionId };

  const finished = (async () => {
    let reading: InspectionReading;
    try {
      const result = await runInspection(
        {
          ...deps.inspect,
          event: (event) => {
            deps.observe.event(event);
          },
          problem: (error) => {
            deps.observe.problem(
              { message: 'the inspection could not run', inspectionId },
              error,
            );
          },
        },
        assignment,
        abandoned.signal,
      );
      if (result.kind === 'abandoned') {
        deps.observe.event({
          message: 'the inspection stopped being ours, so nothing was sent',
          inspectionId,
        });
        return;
      }
      // A fault of ours the sequence does not name: reported in full here,
      // and the check ends could-not-run, with what it read, rather than
      // waiting out its lease.
      if (result.kind === 'failed')
        deps.observe.problem(
          {
            message: 'the inspection failed outside its own handling',
            inspectionId,
          },
          result.error,
        );
      reading = result.reading;
    } catch (error: unknown) {
      // Thrown while it was already ending (reading the public pages after
      // a named stop): reported the same way, with nothing it read.
      deps.observe.problem(
        {
          message: 'the inspection failed outside its own handling',
          inspectionId,
        },
        error,
      );
      reading = { ...NOTHING_READ, outcome: 'runner_failed' };
    }
    await deliver(deps, abandoned.signal, { ...base, ...reading });
  })();

  return {
    finished,
    abandon: () => {
      abandoned.abort();
    },
  };
}

/** Delivers how the inspection ended until it is taken, refused or abandoned. */
async function deliver(
  deps: InspectionAttemptDependencies,
  abandoned: AbortSignal,
  report: SimulationInspectionReport,
): Promise<void> {
  const { inspectionId } = report;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const answer = await deps.control.inspectionReport(report);
      deps.observe.event({
        message: 'reported how the inspection ended',
        inspectionId,
        outcome: report.outcome,
        answer: answer.kind,
      });
      return;
    } catch (error: unknown) {
      const ids = { inspectionId, attempt };
      if (error instanceof ControlPlaneError && error.refused) {
        deps.observe.problem(
          {
            message: 'the control plane refused how the inspection ended',
            ...ids,
          },
          error,
        );
        return;
      }
      deps.observe.retrying(
        { message: 'could not deliver how the inspection ended', ...ids },
        error,
      );
      await deps.wait(
        deps.reportBackoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        abandoned,
      );
      if (abandoned.aborted) {
        deps.observe.problem(
          { message: 'gave up delivering how the inspection ended', ...ids },
          error,
        );
        return;
      }
    }
  }
}
