/**
 * Status from runs:
 * Fixed only when runs show the problem gone, never by a click;
 * back to Open, came back, only from runs after it became Fixed.
 * Muted is a person's and the pass never changes it. Pure.
 */
import type { RecommendationStatus } from '@agentrail/contracts';

import type { PassRun } from '../simulation-analytics/index.js';

/** Two runs raise an issue; the same count proves it gone or back. */
export const RUNS_TO_RAISE = 2;

export type StatusChange =
  | { readonly to: 'fixed'; readonly runIds: string[] }
  | { readonly to: 'open'; readonly cameBack: true; readonly runIds: string[] };

export function decideStatus(input: {
  readonly status: RecommendationStatus;
  readonly statusChangedAt: Date;
  /** When the last hitting run ended. */
  readonly lastSeenAt: Date;
  /** The pairs that hit it, from the stored runs behind it. */
  readonly hitPairs: ReadonlySet<string>;
  /** This window's runs that hit it. */
  readonly hits: readonly PassRun[];
  /** This window's runs that reached its place, hits included. */
  readonly reached: readonly PassRun[];
}): StatusChange | undefined {
  if (input.status === 'open') {
    if (input.hits.length > 0) return undefined;
    const clean = input.reached.filter(
      (run) =>
        run.startedAt > input.lastSeenAt &&
        run.outcome !== null &&
        run.outcome !== 'unobservable' &&
        run.outcome !== 'undetermined',
    );
    const counts = new Map<string, number>();
    for (const run of clean)
      counts.set(run.agentModelId, (counts.get(run.agentModelId) ?? 0) + 1);
    return enoughCleanRuns(input.hitPairs, counts)
      ? { to: 'fixed', runIds: clean.map((run) => run.runId) }
      : undefined;
  }
  if (input.status === 'fixed') {
    const after = input.hits.filter(
      (run) => run.startedAt > input.statusChangedAt,
    );
    return after.length >= RUNS_TO_RAISE
      ? { to: 'open', cameBack: true, runIds: after.map((run) => run.runId) }
      : undefined;
  }
  return undefined;
}

/** Every active historical hitting pair, or a fresh pair if none remain. */
export function enoughCleanRuns(
  hittingPairs: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
): boolean {
  return hittingPairs.size === 0
    ? [...counts.values()].some((count) => count >= RUNS_TO_RAISE)
    : [...hittingPairs].every(
        (pair) => (counts.get(pair) ?? 0) >= RUNS_TO_RAISE,
      );
}
