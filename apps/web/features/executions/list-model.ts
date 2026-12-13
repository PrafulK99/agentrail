import type { SimulationExecution } from '@agentrail/contracts';
import { executionCopy as copy } from './copy';

export const EXECUTION_PAGE_SIZES = [10, 20, 50] as const;
export const DEFAULT_EXECUTION_PAGE_SIZE = 20;

/** A window the list asks the server for. Absent from the URL means all of them. */
export const EXECUTION_RANGES = ['today', '7d', '30d'] as const;
export type ExecutionRange = (typeof EXECUTION_RANGES)[number];

export type ResultTone = 'neutral' | 'success' | 'warning' | 'error';

export type ResultPresentation = {
  label: string;
  tone: ResultTone;
  cause?: string;
};

export function executionRange(
  value: string | null,
): ExecutionRange | undefined {
  for (const range of EXECUTION_RANGES) {
    if (range === value) return range;
  }
  return undefined;
}

/**
 * When a run ran; a run waiting, or cancelled before it ever started (a PR
 * check's test run), is placed by when it was launched.
 */
export function ranAt(execution: SimulationExecution) {
  return execution.state === 'queued'
    ? execution.createdAt
    : (execution.startedAt ?? execution.createdAt);
}

export function resultPresentation(
  execution: SimulationExecution,
): ResultPresentation {
  if (execution.state !== 'ended') {
    return { label: copy.statuses[execution.status], tone: 'neutral' };
  }
  if (execution.status === 'finished') {
    return { label: copy.statuses.finished, tone: 'success' };
  }
  if (execution.status === 'cancelled') {
    return { label: copy.statuses.cancelled, tone: 'neutral' };
  }
  return {
    label:
      execution.status === 'failed'
        ? copy.runFailed
        : copy.statuses[execution.status],
    tone: 'error',
  };
}
