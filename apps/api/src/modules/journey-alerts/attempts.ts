import {
  stepKeyOf,
  type AlertAttempt,
  type JourneyOutcome,
} from './matcher.js';

/** A second, conflicting terminal can still change a success or failure
 * to unknown. Only projection can confirm the correction window has closed. */
export function attemptForAlerts(
  attempt: AlertAttempt & { readonly nextEvaluationAt: Date | null },
): AlertAttempt {
  return attempt.nextEvaluationAt !== null
    ? { ...attempt, state: 'pending' }
    : attempt;
}

export interface AttemptCorrection {
  readonly workflowId: string;
  readonly workflowVersionId: string;
  readonly stopKey: string;
  readonly completed: boolean;
}

/** An unknown answer names the original job's last step. Keep that version
 * even if a different job definition is in use by the time evidence arrives. */
export function correctedOutcome(
  correction: AttemptCorrection,
): JourneyOutcome {
  const { workflowId, workflowVersionId, stopKey, completed } = correction;
  const job = { kind: 'job', workflowId, workflowVersionId } as const;
  return completed
    ? { ...job, result: 'finished' }
    : {
        ...job,
        result: 'stopped',
        stopKey: stepKeyOf(stopKey),
        answer: 'failed',
      };
}
