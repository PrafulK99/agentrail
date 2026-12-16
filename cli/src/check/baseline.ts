// `agentrail check --baseline <file>`: compares this run with an earlier
// `--format json` (or `--json-file`) report, so CI can fail on a regression
// alone. It reads only the file it is given: no network.
import { readFile } from 'node:fs/promises';

import type { ReadinessCheckResult } from '@agentrail/readiness-contracts';

import type { CheckRow, Report } from './report.js';

const STATUSES: ReadonlySet<string> = new Set<ReadinessCheckResult['status']>([
  'passed',
  'warning',
  'failed',
  'not_applicable',
  'couldnt_check',
]);

/** The parts of an earlier report a comparison reads. */
export interface Baseline {
  readonly url: string;
  readonly score: number | null;
  readonly profile: {
    readonly kind: string;
    readonly browser: boolean;
    readonly emulateAgents: boolean;
    readonly method: number;
  };
  readonly checks: readonly {
    readonly id: string;
    readonly status: ReadinessCheckResult['status'];
    readonly counted: boolean;
  }[];
}

/** A baseline file that cannot be used: the message says why. */
export class BaselineError extends Error {
  override readonly name = 'BaselineError';
}

/** A check that moved between passing and falling short. */
export interface CheckChange {
  readonly id: string;
  readonly name: string;
  readonly layer: CheckRow['layer'];
  readonly from: ReadinessCheckResult['status'];
  readonly to: ReadinessCheckResult['status'];
}

export interface BaselineComparison {
  /** The URL the baseline scanned (a production URL beside a preview's). */
  readonly url: string;
  /** The baseline's score; null when it was not scored. */
  readonly score: number | null;
  /** This run's score minus the baseline's; null when either is unscored. */
  readonly scoreDelta: number | null;
  /** The baseline was scored and this run was not (the site now needs a sign-in). */
  readonly scoreLost: boolean;
  /** Passed in the baseline; fall short now (failed, warning, or a read that failed). */
  readonly newlyFailing: readonly CheckChange[];
  /** Fell short in the baseline; pass now. */
  readonly newlyFixed: readonly CheckChange[];
  /** Profile fields that differ, as "emulateAgents (baseline true, now false)". */
  readonly profileMismatch: readonly string[];
  /** The score dropped or was lost, or a check that passed falls short. */
  readonly regressed: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The report in `path`, or a BaselineError naming what is wrong with it. */
export async function readBaseline(path: string): Promise<Baseline> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code === 'ENOENT' ||
      code === 'EACCES' ||
      code === 'EPERM' ||
      code === 'EISDIR' ||
      code === 'ENOTDIR' ||
      code === 'ENAMETOOLONG' ||
      code === 'ELOOP' ||
      code === 'EINVAL'
    )
      throw new BaselineError(`it could not be read (${code})`);
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new BaselineError(
        'it is not JSON. Give it a report written by --format json or --json-file',
      );
    throw error;
  }
  return parseBaseline(value);
}

/** An earlier report's fields, checked; a BaselineError names the first that is wrong. */
export function parseBaseline(value: unknown): Baseline {
  const wrong = (what: string) =>
    new BaselineError(
      `it is not an agentrail check JSON report: ${what}. Give it a report written by --format json or --json-file`,
    );
  if (!isObject(value)) throw wrong('it is not a JSON object');
  if (!isObject(value.tool) || value.tool.name !== 'agentrail-cli')
    throw wrong('"tool.name" is not "agentrail-cli"');
  if (typeof value.url !== 'string') throw wrong('"url" is missing');
  const { score } = value;
  if (score !== null && (typeof score !== 'number' || !Number.isFinite(score)))
    throw wrong('"score" is neither a number nor null');
  const { profile } = value;
  if (
    !isObject(profile) ||
    typeof profile.kind !== 'string' ||
    typeof profile.browser !== 'boolean' ||
    typeof profile.emulateAgents !== 'boolean' ||
    typeof profile.method !== 'number'
  )
    throw wrong('"profile" lacks kind, browser, emulateAgents or method');
  if (!Array.isArray(value.checks)) throw wrong('"checks" is not a list');
  const seenIds = new Set<string>();
  const checks = (value.checks as unknown[]).map((row, index) => {
    if (
      !isObject(row) ||
      typeof row.id !== 'string' ||
      typeof row.status !== 'string' ||
      !STATUSES.has(row.status) ||
      typeof row.counted !== 'boolean'
    )
      throw wrong(
        `"checks[${String(index)}]" lacks an id, a known status or counted`,
      );
    if (seenIds.has(row.id))
      throw wrong(`"checks" contains duplicate id "${row.id}"`);
    seenIds.add(row.id);
    return {
      id: row.id,
      status: row.status as ReadinessCheckResult['status'],
      counted: row.counted,
    };
  });
  return {
    url: value.url,
    score,
    profile: {
      kind: profile.kind,
      browser: profile.browser,
      emulateAgents: profile.emulateAgents,
      method: profile.method,
    },
    checks,
  };
}

/** Counted and passed. Emerging checks are never counted, so never here. */
const passes = (row: { counted: boolean; status: string }) =>
  row.counted && row.status === 'passed';

/** Counted and not passed: the report's "falling short" (`failing`). */
const fallsShort = (row: { counted: boolean; status: string }) =>
  row.counted && row.status !== 'passed';

/**
 * This run against the baseline. A check in only one of the two (the catalog
 * changed between versions) is neither newly failing nor newly fixed.
 */
export function compareBaseline(
  baseline: Baseline,
  report: Report,
): BaselineComparison {
  const before = new Map(baseline.checks.map((row) => [row.id, row]));
  const newlyFailing: CheckChange[] = [];
  const newlyFixed: CheckChange[] = [];
  for (const row of report.checks) {
    const was = before.get(row.id);
    if (was === undefined) continue;
    const change = {
      id: row.id,
      name: row.name,
      layer: row.layer,
      from: was.status,
      to: row.status,
    };
    if (passes(was) && fallsShort(row)) newlyFailing.push(change);
    else if (fallsShort(was) && passes(row)) newlyFixed.push(change);
  }
  const byId = (a: CheckChange, b: CheckChange) => (a.id < b.id ? -1 : 1);
  newlyFailing.sort(byId);
  newlyFixed.sort(byId);

  const scoreDelta =
    baseline.score === null || report.score === null
      ? null
      : report.score - baseline.score;
  const scoreLost = baseline.score !== null && report.score === null;

  const profileMismatch: string[] = [];
  const now = report.profile;
  for (const field of ['kind', 'browser', 'emulateAgents', 'method'] as const)
    if (baseline.profile[field] !== now[field])
      profileMismatch.push(
        `${field} (baseline ${String(baseline.profile[field])}, now ${String(now[field])})`,
      );

  return {
    url: baseline.url,
    score: baseline.score,
    scoreDelta,
    scoreLost,
    newlyFailing,
    newlyFixed,
    profileMismatch,
    regressed:
      scoreLost ||
      (scoreDelta !== null && scoreDelta < 0) ||
      newlyFailing.length > 0,
  };
}

/** "+3", "-2", "0". */
export function signed(delta: number): string {
  return delta > 0 ? `+${String(delta)}` : String(delta);
}
