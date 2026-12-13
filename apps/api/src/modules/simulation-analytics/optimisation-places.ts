import type {
  SimulationEfficiency,
  SimulationPlaces,
  SimulationSurface,
} from '@agentrail/contracts';

import { maskPlace } from '../../domain/place-masking.js';
import { InvariantViolationError } from '../../errors/index.js';
import type {
  AskPlaceRow,
  DocsReadRow,
  DoneRunRow,
  ProductStepRow,
  RecommendationPlaceRow,
} from './optimisation-repository.js';

/**
 * One ask's places per pair, from the done
 * runs and their product-step rows. Pure. Each place is masked
 * (`maskPlace`), so two runs that read one endpoint with different ids touch
 * one place; then, per pair and place: the done runs that touched it, the
 * median of each run's steps there, the median of each run's bytes there
 * over runs whose steps there received any, and the median position at
 * which runs first reached it, which orders the list like the journey.
 */
export function placesOf(input: {
  readonly scenarioId: string;
  readonly runs: readonly DoneRunRow[];
  readonly steps: readonly ProductStepRow[];
  readonly docsRead: readonly DocsReadRow[];
  /** The workspace's open and Fixed recommendations. */
  readonly recommendations: readonly RecommendationPlaceRow[];
}): SimulationPlaces {
  const pairs = [
    ...new Set([
      ...input.runs.map((run) => run.agent_model_id),
      ...input.docsRead.map((row) => row.agent_model_id),
    ]),
  ].sort();
  const workflowAsk =
    input.docsRead.length === 0
      ? null
      : input.docsRead.some((row) => row.workflow_ask);
  return {
    workflowAsk,
    pairs: pairs.map((agentModelId) => {
      const runs = input.runs.filter(
        (run) => run.agent_model_id === agentModelId,
      );
      const docs = input.docsRead.filter(
        (row) => row.agent_model_id === agentModelId,
      );
      return {
        agentModelId,
        doneRuns: runs.length,
        medianStepsAfterDeadEnd: median(
          runs.map((run) => run.steps_after_dead_end),
        ),
        medianRepeatedSteps: median(runs.map((run) => run.repeated_steps)),
        places: pairPlaces(
          input.steps.filter((step) => step.agent_model_id === agentModelId),
        ),
        recommendations: recommendationsAt(
          input.recommendations,
          input.scenarioId,
          input.steps
            .filter((step) => step.agent_model_id === agentModelId)
            .map((step) => step.place),
        ).map((one) => ({ id: one.id, status: one.status })),
        docsRead: {
          read: groupOf(docs.find((row) => row.read_docs)),
          didNotRead: groupOf(docs.find((row) => !row.read_docs)),
        },
      };
    }),
  };
}

/** One run at one place: steps there, bytes there (null with no exchange), first position. */
interface RunAtPlace {
  readonly steps: number;
  readonly bytes: number | null;
  readonly first: number;
}

interface PlaceRuns {
  readonly surface: SimulationSurface;
  readonly byRun: Map<string, RunAtPlace>;
}

function pairPlaces(
  steps: readonly ProductStepRow[],
): SimulationPlaces['pairs'][number]['places'] {
  const places = new Map<string, PlaceRuns>();
  for (const step of steps) {
    const place = maskPlace(step.place);
    const entry: PlaceRuns = places.get(place) ?? {
      surface: step.surface,
      byRun: new Map<string, RunAtPlace>(),
    };
    const run = entry.byRun.get(step.run_id);
    entry.byRun.set(step.run_id, {
      steps: (run?.steps ?? 0) + 1,
      // A run's bytes at a place are the sum over its steps there.
      bytes:
        step.received_bytes === null
          ? (run?.bytes ?? null)
          : (run?.bytes ?? 0) + step.received_bytes,
      first: Math.min(run?.first ?? step.position, step.position),
    });
    places.set(place, entry);
  }
  return [...places]
    .map(([place, entry]) => {
      const runs = [...entry.byRun.values()];
      return {
        place,
        surface: entry.surface,
        runs: runs.length,
        medianSteps: medianOfSome(runs.map((run) => run.steps)),
        medianReceivedBytes: median(
          runs.flatMap((run) => (run.bytes === null ? [] : [run.bytes])),
        ),
        first: medianOfSome(runs.map((run) => run.first)),
      };
    })
    .sort((a, b) => a.first - b.first || a.place.localeCompare(b.place))
    .map((one) => ({
      place: one.place,
      surface: one.surface,
      runs: one.runs,
      medianSteps: one.medianSteps,
      medianReceivedBytes: one.medianReceivedBytes,
    }));
}

function groupOf(
  row: DocsReadRow | undefined,
): SimulationPlaces['pairs'][number]['docsRead']['read'] {
  return {
    runs: row?.runs ?? 0,
    doneRuns: row?.done_runs ?? 0,
    medianSteps: row?.median_steps ?? null,
    medianTotalTokens: row?.median_total_tokens ?? null,
  };
}

/** The median, as SQL's `percentile_cont(0.5)` takes it; null with no value. */
export function median(values: readonly number[]): number | null {
  return values.length === 0 ? null : medianOfSome(values);
}

/** The median of values that must exist: a place has at least one run. */
function medianOfSome(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (index: number): number => {
    const value = sorted[index];
    if (value === undefined) {
      throw new InvariantViolationError(
        'a median was asked of no values, where one must exist',
      );
    }
    return value;
  };
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? at(middle)
    : (at(middle - 1) + at(middle)) / 2;
}

/** The recommendations whose place one of these step places matches. */
export function recommendationsAt(
  recommendations: readonly RecommendationPlaceRow[],
  scenarioId: string,
  stepPlaces: readonly string[],
): RecommendationPlaceRow[] {
  const touched = new Set(stepPlaces.map(maskPlace));
  return recommendations.filter(
    (one) =>
      (one.scenario_id === null || one.scenario_id === scenarioId) &&
      touched.has(maskPlace(one.place)),
  );
}

/**
 * The graph's Fixed markers: per ask and pair, each
 * recommendation that is Fixed now and whose place the ask's done runs
 * touched on that pair, at the day it became Fixed.
 */
export function fixedMarkersOf(
  askPlaces: readonly AskPlaceRow[],
  recommendations: readonly RecommendationPlaceRow[],
  window: { readonly from: Date; readonly to: Date | undefined },
): SimulationEfficiency['markers'] {
  // Only fixes inside the window: an older one would stretch the graph over
  // periods it has no runs for.
  const fixed = recommendations.filter(
    (one) =>
      one.status === 'fixed' &&
      one.status_changed_at >= window.from &&
      (window.to === undefined || one.status_changed_at <= window.to),
  );
  const byCell = new Map<string, { row: AskPlaceRow; places: string[] }>();
  for (const row of askPlaces) {
    const key = `${row.scenario_id}|${row.agent_model_id}`;
    const entry = byCell.get(key) ?? { row, places: [] };
    entry.places.push(row.place);
    byCell.set(key, entry);
  }
  return [...byCell.values()].flatMap(({ row, places }) =>
    recommendationsAt(fixed, row.scenario_id, places).map((one) => ({
      scenarioId: row.scenario_id,
      agentModelId: row.agent_model_id,
      recommendationId: one.id,
      fixedAt: one.status_changed_at.toISOString(),
    })),
  );
}
