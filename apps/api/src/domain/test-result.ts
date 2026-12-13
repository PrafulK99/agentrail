import type {
  SimulationProxyRule,
  SimulationRunEnding,
  SimulationTestMeasureResult,
  SimulationTestOverallResult,
  SimulationTestPairResult,
  SimulationTestPairResultValue,
  SimulationTestPlan,
  SimulationTestResult,
  SimulationTestSide,
} from '@agentrail/contracts';

import { exactRankTest, holmAdjusted, median } from './rank-test.js';
import { wilsonInterval } from './wilson.js';

/**
 * A test's result from its runs. Pure.
 *
 * Both sides count only runs that requested an edited address where the
 * edit applies to the live response, decided by the same proxy matcher on
 * both (`served_edit` with a true flag): side A in mark mode, side B in
 * apply mode. Comparing B runs that saw the edit against every A run would
 * mix the edit's effect with which runs reach the page at all.
 */

export interface TestRun {
  readonly id: string;
  readonly agentModelId: string;
  /** The ask the run is of. */
  readonly scenarioVersionId: string;
  readonly side: SimulationTestSide;
  readonly state: 'queued' | 'running' | 'ended';
  /**
   * `could_not_start` and `interrupted` are Argus's side; a provider refusal
   * (credit, quota) that ended a run ends it `interrupted`. `cancelled`: its
   * test was cancelled before it started.
   */
  readonly ending: SimulationRunEnding | null;
  /** Its latest judging pass; null before one starts. */
  readonly judging: 'judging' | 'judged' | 'failed' | 'no_record' | null;
  /**
   * Its reach (`servedEditOf`): null when no reach rule matched an exchange
   * of it, true when any such exchange says the rule applies, false when
   * all say not.
   */
  readonly servedEdit: boolean | null;
  /** It did the job. */
  readonly done: boolean;
  /** Product-touching steps; null with no workflow version. */
  readonly steps: number | null;
  readonly tokens: number | null;
}

/** One exchange a rule matched, as its `served_edit` data point holds it. */
export interface ServedEdit {
  readonly rule: string;
  readonly url: string;
  readonly applies: boolean;
}

/**
 * A run's reach: only exchanges of reach
 * rules count, and of a route with reach paths only those paths. A PR
 * check's npm metadata `replace` is matched on every run that reads npm's
 * metadata, but an agent can still install a version its lockfile pins, so
 * only its build's tarball download is reach. Recommendations' rules are
 * all reach rules, so their runs read as before.
 */
export function servedEditOf(
  rules: readonly SimulationProxyRule[],
  edits: readonly ServedEdit[],
): boolean | null {
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  const reaching = edits.filter((edit) => {
    const rule = byId.get(edit.rule);
    if (rule === undefined || !rule.reach) return false;
    if (rule.kind !== 'route' || rule.reachPaths === undefined) return true;
    return (
      URL.canParse(edit.url) &&
      rule.reachPaths.includes(new URL(edit.url).pathname)
    );
  });
  if (reaching.length === 0) return null;
  return reaching.some((edit) => edit.applies);
}

type Standing =
  'pending' | 'left_out' | 'counted' | 'did_not_apply' | 'did_not_reach';

function standingOf(run: TestRun, twoSided: boolean): Standing {
  if (
    run.state === 'ended' &&
    (run.ending === 'could_not_start' ||
      run.ending === 'interrupted' ||
      run.ending === 'cancelled' ||
      run.judging === 'failed' ||
      run.judging === 'no_record')
  )
    return 'left_out';
  if (run.state !== 'ended' || run.judging !== 'judged') return 'pending';
  if (!twoSided) return 'counted';
  if (run.servedEdit === true) return 'counted';
  return run.servedEdit === false ? 'did_not_apply' : 'did_not_reach';
}

/** Whether `x of n` against `y of m` are apart by the Wilson rule. */
function apart(x: number, n: number, y: number, m: number): -1 | 0 | 1 {
  const a = wilsonInterval(x, n);
  const b = wilsonInterval(y, m);
  if (b.low > a.high) return 1;
  if (b.high < a.low) return -1;
  return 0;
}

/** The least finish count on B that 0 of `n` on A could be told apart from. */
function leastApart(n: number, m: number): number | null {
  for (let x = 1; x <= m; x += 1) if (apart(0, n, x, m) === 1) return x;
  return null;
}

function smallestChange(n: number, m: number): string | null {
  const x = leastApart(n, m);
  return x === null ? null : `0 of ${n} → ${x} of ${m}`;
}

/** No outcome at these counts could be told apart from noise. */
function tooFew(n: number, m: number): boolean {
  return (
    n === 0 || m === 0 || (apart(0, n, m, m) === 0 && apart(n, n, 0, m) === 0)
  );
}

/** What a test at these counts can detect, in plain words. */
export function testNote(runsPerSide: number): string {
  const x = leastApart(runsPerSide, runsPerSide);
  const runs = `${String(runsPerSide)} ${runsPerSide === 1 ? 'run' : 'runs'}`;
  if (x === null || x > runsPerSide / 2)
    return `With ${runs} per side, only a large change shows clearly. Add runs for a clearer answer.`;
  return `With ${runs} per side, a change from 0 of ${String(runsPerSide)} to ${String(x)} of ${String(runsPerSide)} shows clearly.`;
}

type Measure = 'steps' | 'tokens';

/** One cell: a pair over every ask. */
interface CellRuns {
  readonly key: string;
  readonly a: readonly TestRun[];
  readonly b: readonly TestRun[];
}

type CellResult = Omit<SimulationTestPairResult, 'agentModelId' | 'counted'>;

export function workOutTestResult(input: {
  readonly plan: SimulationTestPlan;
  /** False for a Recheck: side A only. */
  readonly twoSided: boolean;
  /**
   * A PR check's test: each pair's result also carries its counted runs per
   * side and which of them did the job, which a
   * check decides each entry from. A recommendation's test has none.
   */
  readonly countsBySide: boolean;
  readonly runs: readonly TestRun[];
}): { readonly result: SimulationTestResult; readonly settled: boolean } {
  const { plan, twoSided, countsBySide, runs } = input;
  const standing = new Map(
    runs.map((run) => [run.id, standingOf(run, twoSided)]),
  );
  const pending = runs.filter(
    (run) => standing.get(run.id) === 'pending',
  ).length;

  const count = (list: readonly TestRun[], ...of: Standing[]) =>
    list.filter((run) => of.includes(standing.get(run.id) ?? 'pending')).length;
  const counted = (list: readonly TestRun[]) =>
    list.filter((run) => standing.get(run.id) === 'counted');
  const doneValues = (list: readonly TestRun[], measure: Measure) =>
    counted(list)
      .filter((run) => run.done)
      .flatMap((run) => (run[measure] === null ? [] : [run[measure]]));

  const countedSide = (list: readonly TestRun[]) => {
    const kept = counted(list);
    return {
      runIds: kept.map((run) => run.id),
      doneRunIds: kept.filter((run) => run.done).map((run) => run.id),
    };
  };

  const cellOf = (key: string, keep: (run: TestRun) => boolean): CellRuns => ({
    key,
    a: runs.filter((run) => keep(run) && run.side === 'a'),
    b: runs.filter((run) => keep(run) && run.side === 'b'),
  });
  const pairCells = plan.pairs.map((pair) =>
    cellOf(pair, (run) => run.agentModelId === pair),
  );
  // Every rank test of the test first, so Holm adjusts them together.
  const family = twoSided ? pairCells : [];
  const rankInputs = family.flatMap((cell) =>
    (['steps', 'tokens'] as const).flatMap((measure) => {
      const a = doneValues(cell.a, measure);
      const b = doneValues(cell.b, measure);
      return a.length > 0 && b.length > 0
        ? [{ key: cell.key, measure, a, b }]
        : [];
    }),
  );
  const tests = rankInputs.map((one) => exactRankTest(one.a, one.b));
  const adjusted = holmAdjusted(tests.map((one) => one.p));
  const rankOf = (key: string, measure: Measure) => {
    const index = rankInputs.findIndex(
      (one) => one.key === key && one.measure === measure,
    );
    return index === -1
      ? undefined
      : { test: tests[index], p: adjusted[index] };
  };

  const resultOf = (cell: CellRuns): CellResult => {
    const { a, b } = cell;
    const judged = {
      a: count(a, 'counted', 'did_not_apply', 'did_not_reach'),
      b: count(b, 'counted', 'did_not_apply', 'did_not_reach'),
    };
    const reached = { a: count(a, 'counted'), b: count(b, 'counted') };
    const base = {
      reached,
      judged,
      leftOut: { a: count(a, 'left_out'), b: count(b, 'left_out') },
      didNotApply: {
        a: count(a, 'did_not_apply'),
        b: count(b, 'did_not_apply'),
      },
      runIds: { a: a.map((run) => run.id), b: b.map((run) => run.id) },
      finish: null,
      steps: null,
      tokens: null,
      smallestChange: null,
    };
    const waiting = count([...a, ...b], 'pending') > 0;
    const nothing = (): SimulationTestPairResultValue =>
      waiting ? 'pending' : 'not_tested';
    if (!twoSided)
      return { ...base, result: judged.a === 0 ? nothing() : 'counted' };
    if (judged.a + judged.b === 0) return { ...base, result: nothing() };
    if (judged.b === 0) return { ...base, result: nothing() };
    // B runs asked for an edited address and none received the edit: fix
    // not seen. No B run asked at all (the page read on the
    // agent's own servers) is too few reached, then measured after you ship.
    if (reached.b === 0 && base.didNotApply.b > 0)
      return { ...base, result: 'fix_not_seen' };
    if (tooFew(reached.a, reached.b))
      return { ...base, result: 'too_few_reached' };

    const doneA = counted(a).filter((run) => run.done).length;
    const doneB = counted(b).filter((run) => run.done).length;
    const finishWay = apart(doneA, reached.a, doneB, reached.b);
    const finish: SimulationTestMeasureResult =
      finishWay === 1
        ? 'helped'
        : finishWay === -1
          ? 'worse'
          : 'no_clear_change';
    const measure = (name: Measure) => {
      const found = rankOf(cell.key, name);
      const va = doneValues(a, name);
      const vb = doneValues(b, name);
      if (found?.test === undefined || found.p === undefined)
        return {
          doneA: va.length,
          doneB: vb.length,
          medianA: median(va),
          medianB: median(vb),
          adjustedP: null,
          result: 'no_clear_change' as const,
        };
      // Fewer steps and fewer tokens are better.
      const result: SimulationTestMeasureResult =
        found.p >= 0.05
          ? 'no_clear_change'
          : found.test.bHigher
            ? 'worse'
            : 'helped';
      return {
        doneA: va.length,
        doneB: vb.length,
        medianA: median(va),
        medianB: median(vb),
        adjustedP: found.p,
        result,
      };
    };
    const steps = measure('steps');
    const tokens = measure('tokens');
    const all = [finish, steps.result, tokens.result];
    const result: SimulationTestPairResultValue = all.includes('worse')
      ? 'worse'
      : finish === 'helped' ||
          steps.result === 'helped' ||
          tokens.result === 'helped'
        ? 'helped'
        : 'no_clear_change';
    return {
      ...base,
      result,
      finish: {
        a: { done: doneA, counted: reached.a },
        b: { done: doneB, counted: reached.b },
        result: finish,
      },
      steps,
      tokens,
      smallestChange: smallestChange(reached.a, reached.b),
    };
  };

  const pairs: SimulationTestPairResult[] = pairCells.map((cell) => ({
    agentModelId: cell.key,
    ...resultOf(cell),
    ...(countsBySide
      ? {
          counted: {
            a: countedSide(cell.a),
            b: countedSide(cell.b),
          },
        }
      : {}),
  }));

  const runsPerSide = Math.max(
    plan.runsPerSide,
    ...pairCells.flatMap((cell) => [cell.a.length, cell.b.length]),
  );
  return {
    result: {
      overall: twoSided ? overallOf(plan, pairs) : null,
      worsePairs: pairs
        .filter((one) => one.result === 'worse')
        .map((one) => one.agentModelId),
      pairs,
      note: twoSided ? testNote(runsPerSide) : '',
      pending,
    },
    settled: pending === 0,
  };
}

const TESTED: readonly SimulationTestPairResultValue[] = [
  'helped',
  'worse',
  'no_clear_change',
];

/**
 * Helped only when every tested pair that had the problem helped.
 * Null while no pair has a result to state: every run still pending or left
 * out on Argus's side says nothing about the edit, and the screen
 * then shows Not tested rather than a result.
 */
function overallOf(
  plan: SimulationTestPlan,
  pairs: readonly SimulationTestPairResult[],
): SimulationTestOverallResult | null {
  if (
    pairs.every(
      (one) => one.result === 'not_tested' || one.result === 'pending',
    )
  )
    return null;
  const tested = pairs.filter((one) => TESTED.includes(one.result));
  const problem = pairs.filter((one) =>
    plan.problemPairs.includes(one.agentModelId),
  );
  const testedProblem = problem.filter((one) => TESTED.includes(one.result));
  const anyWorse = tested.some((one) => one.result === 'worse');
  const anyHelped = tested.some((one) => one.result === 'helped');
  if (anyWorse && !anyHelped) return 'worse';
  if (
    !anyWorse &&
    testedProblem.length > 0 &&
    testedProblem.every((one) => one.result === 'helped')
  )
    return 'helped';
  if (
    testedProblem.length === 0 &&
    problem.some((one) => one.result === 'too_few_reached')
  )
    return 'measured_after_shipping';
  const seen = pairs.filter(
    (one) => one.judged.a + one.judged.b > 0 && one.result !== 'not_tested',
  );
  if (seen.length > 0 && seen.every((one) => one.result === 'fix_not_seen'))
    return 'fix_not_seen';
  return 'no_clear_change';
}
