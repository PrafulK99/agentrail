import type { SimulationTestMeasureResult } from '@agentrail/contracts';

import { exactRankTest, holmAdjusted } from '../../domain/rank-test.js';
import { wilsonInterval } from '../../domain/wilson.js';
import type { PassRun } from '../simulation-analytics/index.js';

/**
 * Measured after you ship: for the pairs a test could not measure, the same
 * asks' scheduled runs in the seven days before the page changed against
 * the seven days after, by the same rules as a test, with any model or agent
 * version change between the windows beside the result. Pure; worked out on
 * read and never stored.
 */

export interface AfterShippingPair {
  readonly agentModelId: string;
  readonly before: { readonly done: number; readonly runs: number };
  readonly after: { readonly done: number; readonly runs: number };
  readonly finish: SimulationTestMeasureResult;
  readonly steps: SimulationTestMeasureResult | null;
  readonly tokens: SimulationTestMeasureResult | null;
  readonly changes: readonly {
    readonly from: string;
    readonly to: string;
    readonly on: Date;
  }[];
}

/** The run did the job: its outcome, or with no workflow its choice. */
export function didTheJob(run: PassRun): boolean {
  if (run.workflowVersionId === null)
    return (
      run.finalChoice?.kind === 'workspace_product' &&
      run.finalChoice.key === run.productKey
    );
  return (
    run.outcome === 'used_the_product' ||
    run.outcome === 'needed_person_then_used' ||
    run.outcome === 'done_expected_route' ||
    run.outcome === 'done_other_route' ||
    run.outcome === 'done_needed_person'
  );
}

function versionOf(run: PassRun): string | null {
  if (run.modelServed === null && run.harnessVersion === null) return null;
  return [run.modelServed, run.harnessVersion]
    .filter((part) => part !== null)
    .join(' · ');
}

/** What the after window ran that the before window never did, and from when. */
function changesOf(
  before: readonly PassRun[],
  after: readonly PassRun[],
): AfterShippingPair['changes'] {
  const seen = new Map<string, number>();
  for (const run of before) {
    const version = versionOf(run);
    if (version !== null) seen.set(version, (seen.get(version) ?? 0) + 1);
  }
  const usual = [...seen].sort((x, y) => y[1] - x[1])[0]?.[0];
  if (usual === undefined) return [];
  const changes: { from: string; to: string; on: Date }[] = [];
  for (const run of after) {
    const version = versionOf(run);
    if (
      version !== null &&
      !seen.has(version) &&
      !changes.some((one) => one.to === version)
    )
      changes.push({ from: usual, to: version, on: run.endedAt });
  }
  return changes;
}

export function afterShipping(input: {
  readonly pairs: readonly string[];
  readonly before: readonly PassRun[];
  readonly after: readonly PassRun[];
}): AfterShippingPair[] {
  const of = (runs: readonly PassRun[], pair: string) =>
    runs.filter((run) => run.agentModelId === pair);
  // Every rank test first, so Holm adjusts them together.
  const ranks: {
    readonly pair: string;
    readonly measure: 'steps' | 'tokens';
    readonly a: number[];
    readonly b: number[];
  }[] = [];
  for (const pair of input.pairs)
    for (const measure of ['steps', 'tokens'] as const) {
      const values = (runs: readonly PassRun[]) =>
        of(runs, pair)
          .filter(didTheJob)
          .flatMap((run) => {
            const value =
              measure === 'steps' ? run.productTouchingSteps : run.tokens;
            return value === null ? [] : [value];
          });
      const a = values(input.before);
      const b = values(input.after);
      if (a.length > 0 && b.length > 0) ranks.push({ pair, measure, a, b });
    }
  const tests = ranks.map((one) => exactRankTest(one.a, one.b));
  const adjusted = holmAdjusted(tests.map((one) => one.p));
  const verdict = (
    pair: string,
    measure: 'steps' | 'tokens',
  ): SimulationTestMeasureResult | null => {
    const index = ranks.findIndex(
      (one) => one.pair === pair && one.measure === measure,
    );
    const test = tests[index];
    const p = adjusted[index];
    if (test === undefined || p === undefined) return null;
    if (p >= 0.05) return 'no_clear_change';
    return test.bHigher ? 'worse' : 'helped';
  };

  return input.pairs.flatMap((pair) => {
    const before = of(input.before, pair);
    const after = of(input.after, pair);
    if (before.length === 0 || after.length === 0) return [];
    const doneBefore = before.filter(didTheJob).length;
    const doneAfter = after.filter(didTheJob).length;
    const a = wilsonInterval(doneBefore, before.length);
    const b = wilsonInterval(doneAfter, after.length);
    const finish: SimulationTestMeasureResult =
      b.low > a.high ? 'helped' : b.high < a.low ? 'worse' : 'no_clear_change';
    return [
      {
        agentModelId: pair,
        before: { done: doneBefore, runs: before.length },
        after: { done: doneAfter, runs: after.length },
        finish,
        steps: verdict(pair, 'steps'),
        tokens: verdict(pair, 'tokens'),
        changes: changesOf(before, after),
      },
    ];
  });
}
