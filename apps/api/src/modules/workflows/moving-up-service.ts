import type { DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import {
  DONE_OUTCOMES,
  findJudgedRunForMovingUp,
  type JudgedRunForMovingUp,
} from './moving-up-repository.js';
import type { Scope } from './repository.js';

/**
 * Moving up: a run judged done on a version that is not
 * proven starts the workflow writer on that run's record, once per version.
 * This decides only whether it is due; whether the version written there is
 * proven is decided by code when generation reads its signals on that same
 * record. A judge's "done" alone never marks a workflow proven.
 */

export type MovingUp =
  | {
      readonly kind: 'due';
      readonly workflowId: string;
      readonly versionId: string;
    }
  | { readonly kind: 'not_due'; readonly reason: string };

/**
 * Due only when all hold: (1) the run has a workflow version and it is its
 * workflow's version in use; (2) that version is not proven; (3) the run is
 * a scheduled or run-now run, not a gate run, a baseline or a test run; (4)
 * its judged outcome is done; (5) no other run of that version was judged
 * done before it — one try per version, the first done run. A run judged
 * again is never due: its first judgment was the one that counted, and
 * Inngest drops a repeated event id only within a day.
 */
export function movingUpOf(run: JudgedRunForMovingUp): MovingUp {
  const notDue = (reason: string): MovingUp => ({ kind: 'not_due', reason });
  if (run.versionId === null || run.workflowId === null)
    return notDue('the run has no live workflow version');
  if (run.versionInUseId !== run.versionId)
    return notDue("the run's version is not its workflow's version in use");
  if (run.basis === 'proven') return notDue('the version is already proven');
  if (run.runKind !== 'scenario' || run.testId !== null)
    return notDue('the run is not a scheduled or run-now run');
  if (run.outcome === null || !DONE_OUTCOMES.includes(run.outcome))
    return notDue('the run was not judged done');
  if (run.judgedBefore)
    return notDue('the run was judged before: only its first judgment counts');
  if (run.doneBefore)
    return notDue('another run of the version was judged done first');
  return { kind: 'due', workflowId: run.workflowId, versionId: run.versionId };
}

export interface MovingUpService {
  /** Whether the judged run starts the writer; the one read moving up makes. */
  check(
    scope: Scope,
    judged: { readonly runId: string; readonly passId: string },
  ): Promise<MovingUp>;
}

export function createMovingUpService(input: {
  readonly database: DatabaseRuntime['db'];
}): MovingUpService {
  return {
    async check(scope, judged) {
      const run = await findJudgedRunForMovingUp(input.database, {
        ...scope,
        ...judged,
      });
      if (run === undefined)
        throw new InvariantViolationError(
          `run.judged named run ${judged.runId}, which its workspace does not have`,
        );
      return movingUpOf(run);
    },
  };
}
