import {
  type AgentReadinessOutcome,
  type AgentReadinessScanView,
  type ReadinessCheckStatus,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';
import { dateTime } from '../executions/format';

// The history is newest first, so the first finished scan is the latest
// score: a newer scan that failed or was interrupted has none.
export function latestFinished(scans: readonly AgentReadinessScanView[]) {
  return scans.find(
    (scan) => scan.ending === 'finished' && scan.score !== null,
  );
}

// A workspace has at most one scan waiting, running or being scored.
export function activeScan(scans: readonly AgentReadinessScanView[]) {
  return scans.find((scan) => scan.state !== 'ended');
}

export function scanWhen(scan: Pick<AgentReadinessScanView, 'createdAt'>) {
  return dateTime.format(new Date(scan.createdAt));
}

export function scoreText(score: number) {
  return String(score);
}

// Newest finished scan first, so the one after a scan is the score it moved from.
export function finishedInOrder(scans: readonly AgentReadinessScanView[]) {
  return scans
    .filter((scan) => scan.ending === 'finished' && scan.score !== null)
    .toSorted((left, right) => (left.createdAt < right.createdAt ? 1 : -1));
}

export function previousFinished(
  scans: readonly AgentReadinessScanView[],
  scan: AgentReadinessScanView,
) {
  const finished = finishedInOrder(scans);
  const index = finished.findIndex((item) => item.id === scan.id);
  return index === -1 ? undefined : finished[index + 1];
}

export function scoreDelta(
  scan: AgentReadinessScanView,
  previous: AgentReadinessScanView | undefined,
) {
  if (
    scan.score === null ||
    previous === undefined ||
    previous.score === null
  ) {
    return undefined;
  }
  return scan.score - previous.score;
}

const dayLabelFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
});

export function dayLabel(at: string) {
  return dayLabelFormat.format(new Date(at));
}

/**
 * The host an address names, `www.` kept, as the scan was given it
 * (`hostOf`); the address itself when it names none. Display only.
 */
export function addressHost(url: string) {
  return hostOf(url) ?? url;
}

// The checks a finished scan would gain points from, largest gain first.
export function nextFixes<
  Check extends { readonly name: string; readonly fixGain: number | null },
>(checks: readonly Check[]) {
  return checks
    .flatMap((check) =>
      check.fixGain === null || check.fixGain <= 0
        ? []
        : [{ check, gain: check.fixGain }],
    )
    .toSorted((left, right) => {
      const byGain = right.gain - left.gain;
      return byGain === 0
        ? left.check.name.localeCompare(right.check.name)
        : byGain;
    });
}

// A warning earns part of a check's points, so earned points can be a
// fraction.
const points = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function pointsText(earned: number) {
  return points.format(earned);
}

export const outcomeBadge = {
  pass: 'success',
  fail: 'error',
  unverified: 'warning',
  not_applicable: 'neutral',
} as const satisfies Record<AgentReadinessOutcome, string>;

export const checkBadge = {
  passed: 'success',
  warning: 'warning',
  failed: 'error',
  not_applicable: 'neutral',
  couldnt_check: 'warning',
} as const satisfies Record<ReadinessCheckStatus, string>;
