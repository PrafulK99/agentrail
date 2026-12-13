import type { SimulationCadence } from '@agentrail/contracts';

/**
 * When scenarios run on their own -- the schedule -- with its numbers in one
 * place.
 *
 * A (scenario, agent model) is due while it has fewer runs created since the
 * start of its workspace's current period than the workspace's samples. The
 * period comes from the workspace's cadence.
 */

/**
 * Every thirty minutes. With the cap below, at most 768 runs start a day;
 * a shorter tick raises that ceiling when the volume needs it.
 */
export const PROMPT_SCHEDULE_TICK = '*/30 * * * *';

/**
 * The job tops the queue up to this many queued runs, gate runs and runs
 * waiting for a sign-up inbox not counted, and never past it. Four times a
 * host's concurrency, so a runner has work for the half hour between ticks.
 * The runs waiting for an inbox are bounded by their pairs instead: a pair
 * with one still queued is not due (`findDuePairs`).
 */
export const PROMPT_SCHEDULE_QUEUE_CAP = 16;

/**
 * What a workspace runs with until someone saves its settings: each scenario
 * once a day on each of its agent models.
 */
export const DEFAULT_SAMPLES = 1;
export const DEFAULT_CADENCE: SimulationCadence = 'daily';

/**
 * The start of the period `now` falls in: the UTC day, or the week from
 * Monday 00:00 UTC.
 */
export function startOfCurrentPeriod(
  now: Date,
  cadence: SimulationCadence,
): Date {
  const day = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  if (cadence === 'daily') return new Date(day);
  // getUTCDay counts from Sunday; a week here starts on Monday.
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  return new Date(day - daysSinceMonday * 24 * 60 * 60 * 1000);
}

/**
 * Spending the queue's room on due pairs: one run at a time to the pair with
 * the fewest runs this period so far, the earlier-read pair on a tie. So every
 * pair gets its first run before any gets its second. `pairs` arrive in the
 * due read's order; the result keeps that order and leaves out a pair that
 * gets none.
 */
export function allocateRuns<
  Pair extends { readonly runs: number; readonly missing: number },
>(
  pairs: readonly Pair[],
  room: number,
  quota?: {
    readonly organizationOf: (pair: Pair) => string;
    readonly remainingByOrg: ReadonlyMap<string, number | null>;
  },
): Array<{ pair: Pair; runs: number }> {
  const remainingByOrg = new Map(quota?.remainingByOrg);
  const tally = pairs.map((pair) => ({
    pair,
    runs: pair.runs,
    missing: pair.missing,
    given: 0,
    orgId: quota?.organizationOf(pair),
  }));
  for (let left = room; left > 0; left -= 1) {
    let next: (typeof tally)[number] | undefined;
    for (const entry of tally) {
      if (
        entry.missing === 0 ||
        (entry.orgId !== undefined && remainingByOrg.get(entry.orgId) === 0)
      )
        continue;
      if (next === undefined || entry.runs < next.runs) next = entry;
    }
    if (next === undefined) break;
    next.runs += 1;
    next.missing -= 1;
    next.given += 1;
    if (next.orgId !== undefined) {
      const remaining = remainingByOrg.get(next.orgId);
      if (remaining !== null && remaining !== undefined)
        remainingByOrg.set(next.orgId, remaining - 1);
    }
  }
  return tally
    .filter((entry) => entry.given > 0)
    .map((entry) => ({ pair: entry.pair, runs: entry.given }));
}

/** A starter as the schedule chooses among them. */
export interface PreparedStarter {
  readonly id: string;
  readonly name: string;
  /** Its languages: the registry's tags ("TypeScript", "Python"). */
  readonly tags: readonly string[];
  readonly isDefault: boolean;
}

/**
 * The starter a scenario with no workflow starts from:
 * the first of the product's languages any starter is tagged with, and among
 * those starters the default, else the first by name; no language matched,
 * the default, else the first by name. Only prepared starters are passed in,
 * and the same languages over the same starters always give the same one.
 * Undefined only when no starter is prepared.
 */
export function starterForLanguages(
  starters: readonly PreparedStarter[],
  languages: readonly string[],
): PreparedStarter | undefined {
  const first = (among: readonly PreparedStarter[]) =>
    among.find(({ isDefault }) => isDefault) ??
    [...among].sort((a, b) => a.name.localeCompare(b.name))[0];
  for (const language of languages) {
    const wanted = languageKey(language);
    const tagged = starters.filter(({ tags }) =>
      tags.some((tag) => languageKey(tag) === wanted),
    );
    if (tagged.length > 0) return first(tagged);
  }
  return first(starters);
}

/** "Node.js", "node.js " and "NodeJS" are one language. */
function languageKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9#+]/g, '');
}
