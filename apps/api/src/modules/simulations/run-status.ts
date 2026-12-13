import type {
  SimulationRunEnding,
  SimulationRunState,
  SimulationRunStatus,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';

/**
 * A run's status, the one word a person reads, and the two columns the
 * database keeps it in.
 *
 * PURE: no database, no clock. Each status is exactly one state and, once a
 * run has ended, exactly one ending, so the two can be translated both ways
 * with nothing lost; each direction is a switch the compiler checks, so a
 * status or an ending added later cannot be left out.
 */

/** The statuses of a run that has ended. */
export type EndedRunStatus = Exclude<
  SimulationRunStatus,
  'waiting' | 'running'
>;

/** Where a status lives: a run still waiting or running has no ending. */
export type RunStatusColumns =
  | { readonly state: 'queued' | 'running' }
  | { readonly state: 'ended'; readonly ending: SimulationRunEnding };

export function endedRunStatus(ending: SimulationRunEnding): EndedRunStatus {
  switch (ending) {
    case 'finished':
      return 'finished';
    case 'agent_failed':
      return 'failed';
    case 'time_limit_reached':
      return 'timed_out';
    case 'could_not_start':
      return 'couldnt_start';
    case 'interrupted':
      return 'interrupted';
    case 'cancelled':
      return 'cancelled';
  }
}

export function runStatusColumns(
  status: SimulationRunStatus,
): RunStatusColumns {
  switch (status) {
    case 'waiting':
      return { state: 'queued' };
    case 'running':
      return { state: 'running' };
    case 'finished':
      return { state: 'ended', ending: 'finished' };
    case 'failed':
      return { state: 'ended', ending: 'agent_failed' };
    case 'timed_out':
      return { state: 'ended', ending: 'time_limit_reached' };
    case 'couldnt_start':
      return { state: 'ended', ending: 'could_not_start' };
    case 'interrupted':
      return { state: 'ended', ending: 'interrupted' };
    case 'cancelled':
      return { state: 'ended', ending: 'cancelled' };
  }
}

/** A run's status from its two columns, as a row of the list says it. */
export function runStatusOf(run: {
  readonly state: SimulationRunState;
  readonly ending: SimulationRunEnding | null;
}): SimulationRunStatus {
  switch (run.state) {
    case 'queued':
      return 'waiting';
    case 'running':
      return 'running';
    case 'ended':
      // The run's own check holds an ending beside every ended state.
      if (run.ending === null) {
        throw new InvariantViolationError('an ended run has no ending');
      }
      return endedRunStatus(run.ending);
  }
}
