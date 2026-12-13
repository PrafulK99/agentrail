import type {
  CaptureBundle,
  Finding,
  ReadinessCheckStatus,
  ReadinessDetails,
  ReadinessCheckAnswers,
  ReadinessLookups,
  ReadinessScanKind,
  ReadinessSiteFacts,
} from '@agentrail/readiness-contracts';

import type { CatalogEntry } from '../catalog.js';

/**
 * What a check reads: the scan's evidence, what was decided about the site,
 * what outside sources said about the company, and the answers to the
 * checks' own questions (null for a scan scored without them).
 */
export interface EngineInput {
  readonly bundle: CaptureBundle;
  readonly kind: ReadinessScanKind;
  readonly siteFacts: ReadinessSiteFacts;
  readonly checkAnswers: ReadinessCheckAnswers | null;
  readonly lookups: ReadinessLookups;
}

/**
 * How one check ended, with the points it earned, the reason (its detail
 * sentence is built from `reasonCode` and `details` on read) and the
 * findings it rests on.
 */
export interface CheckOutcome {
  readonly status: ReadinessCheckStatus;
  readonly earned: number;
  readonly reasonCode: string;
  readonly details: ReadinessDetails;
  readonly findings: readonly Finding[];
}

export type Check = (input: EngineInput) => CheckOutcome;

/** A check gave an outcome its catalogue entry makes impossible: our bug. */
export class CheckOutcomeError extends Error {
  override readonly name = 'CheckOutcomeError';
}

/**
 * Refuses an impossible outcome: negative points, `passed` without exactly
 * the check's points, a `warning` with all of them or more (but for a check
 * worth none, which warns with none), or points earned
 * by a check that failed, did not apply or was not checked.
 */
export function guardOutcome(
  entry: CatalogEntry,
  outcome: CheckOutcome,
): CheckOutcome {
  const { status, earned } = outcome;
  const broken =
    !Number.isFinite(earned) ||
    earned < 0 ||
    (status === 'passed' && earned !== entry.points) ||
    // A check worth no points of its own (the WebMCP rows) warns with none.
    (status === 'warning' &&
      (entry.points > 0 ? earned >= entry.points : earned > 0)) ||
    ((status === 'failed' ||
      status === 'not_applicable' ||
      status === 'couldnt_check') &&
      earned !== 0);
  if (broken)
    throw new CheckOutcomeError(
      `check ${entry.id} ended ${status} with ${String(earned)} of ${String(entry.points)} points`,
    );
  for (const finding of outcome.findings)
    if (finding.checkId !== entry.id)
      throw new CheckOutcomeError(
        `check ${entry.id} produced a finding of ${finding.checkId}`,
      );
  return outcome;
}
