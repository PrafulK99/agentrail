import type {
  BrandAttemptResult,
  WorkflowVersionBasis,
} from '@agentrail/contracts';

/**
 * What generation writes for one job on one surface:
 * the table read top to bottom, first match wins. Only ever
 * upwards: nothing a workflow stands on is replaced by less. Pure: the
 * caller reads the attempt, the docs and the version in use; the writers
 * know nothing of this table.
 */

/** The newest job attempt for the pair that has a result (ours are skipped). */
export interface NewestAttempt {
  readonly id: string;
  readonly result: BrandAttemptResult;
  /** The job report's `notMadeReason`, set only with `not_made`. */
  readonly notMadeReason: string | null;
  readonly endedAt: Date;
}

/** The pair's version in use, as the table reads it. */
export interface VersionInUse {
  readonly basis: WorkflowVersionBasis | null;
  readonly stepCount: number;
  /**
   * When the newest attempt any version of the workflow not superseded was
   * written from ended (a gating version not yet in use included), so a
   * version is never written twice from one attempt; null when none was.
   */
  readonly newestAttemptEndedAt: Date | null;
}

export type WhatToWrite =
  /** The surface has no way to do the job: a no-steps generated workflow goes. */
  | { readonly kind: 'archive_goal' }
  | {
      readonly kind: 'attempt';
      readonly attemptId: string;
      readonly mode: 'recording' | 'located';
    }
  | { readonly kind: 'docs' }
  | { readonly kind: 'goal' }
  | { readonly kind: 'nothing' };

export function whatToWrite(input: {
  readonly attempt: NewestAttempt | null;
  /** The job has a docs step generation can draft from. */
  readonly docsSteps: boolean;
  /** Undefined when no workflow exists for the pair yet. */
  readonly inUse: VersionInUse | undefined;
}): WhatToWrite {
  const { attempt, docsSteps, inUse } = input;
  if (
    attempt?.result === 'not_made' &&
    attempt.notMadeReason === 'not_offered_here'
  )
    return { kind: 'archive_goal' };
  if (inUse === undefined) return { kind: 'goal' };
  const newer =
    attempt !== null &&
    (inUse.newestAttemptEndedAt === null ||
      attempt.endedAt > inUse.newestAttemptEndedAt);
  if (attempt !== null && newer && attempt.result === 'done')
    return { kind: 'attempt', attemptId: attempt.id, mode: 'recording' };
  if (
    attempt !== null &&
    newer &&
    attempt.result === 'located' &&
    inUse.basis !== 'proven'
  )
    return { kind: 'attempt', attemptId: attempt.id, mode: 'located' };
  if (
    attempt?.result !== 'done' &&
    attempt?.result !== 'located' &&
    docsSteps &&
    inUse.stepCount === 0
  )
    return { kind: 'docs' };
  return { kind: 'nothing' };
}
