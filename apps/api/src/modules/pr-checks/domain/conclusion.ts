/**
 * Each check-file entry's result, whether it needs base runs, and the
 * check's conclusion. Pure: the
 * entry and its test's stored result come in.
 *
 * "Counted" and "done" are the engine's: a run counts when it reached its
 * build and ended on the agent's side; it is done when the workflow's own
 * success signals say so. Steps and tokens never decide.
 */
import type {
  PrCheckEntry,
  PrCheckEntryResult,
  SimulationTestResult,
} from '@agentrail/contracts';

/** An entry's test as stored: null before it started. */
export interface EntryTest {
  /** Every run settled, so the result is final until runs are added. */
  readonly ended: boolean;
  readonly result: SimulationTestResult | null;
}

interface Side {
  readonly counted: number;
  readonly done: number;
  /** Runs queued on this side at all. */
  readonly runs: number;
}

/** The entry's one pair's counts per side, from the test's stored result. */
export function sidesOf(
  result: SimulationTestResult | null,
): { readonly pr: Side; readonly base: Side } | null {
  const [pair] = result?.pairs ?? [];
  if (pair?.counted === undefined) return null;
  return {
    pr: {
      counted: pair.counted.b.runIds.length,
      done: pair.counted.b.doneRunIds.length,
      runs: pair.runIds.b.length,
    },
    base: {
      counted: pair.counted.a.runIds.length,
      done: pair.counted.a.doneRunIds.length,
      runs: pair.runIds.a.length,
    },
  };
}

/**
 * The PR build's runs are settled and a counted one did not do the job, and
 * no base run was queued yet: the same runs go on the base build.
 */
export function needsBaseRuns(test: EntryTest | null): boolean {
  if (test === null || !test.ended) return false;
  const sides = sidesOf(test.result);
  return (
    sides !== null && sides.base.runs === 0 && sides.pr.counted > sides.pr.done
  );
}

export function entryResultOf(
  entry: PrCheckEntry,
  test: EntryTest | null,
): PrCheckEntryResult {
  if (entry.problem !== null) return 'unresolved';
  if (test === null || !test.ended) return 'testing';
  const sides = sidesOf(test.result);
  if (sides === null) return 'testing';
  const { pr, base } = sides;
  if (pr.counted === 0) return 'not_tested';
  if (pr.done === pr.counted) return 'passed';
  // Base runs are added next (`needsBaseRuns`); until they settle the entry
  // is still testing, never read as "not tested on the base".
  if (base.runs === 0) return 'testing';
  // none of the base runs reached the base build.
  if (base.counted === 0) return 'not_tested_on_base';
  // every counted base run did the job, at least one.
  return base.done === base.counted ? 'new_in_this_pr' : 'already_failing';
}

/**
 * The check's conclusion once every entry settled: failure when
 * any entry is new in this PR; success when every entry passed; neutral
 * otherwise. Null while an entry is still testing.
 */
export function conclusionOf(
  results: readonly PrCheckEntryResult[],
): 'success' | 'failure' | 'neutral' | null {
  if (results.includes('testing')) return null;
  if (results.includes('new_in_this_pr')) return 'failure';
  return results.length > 0 && results.every((one) => one === 'passed')
    ? 'success'
    : 'neutral';
}
