import type {
  AttemptProducerRole,
  WorkflowTrackingRules,
} from '@agentrail/contracts';
export interface AttemptFact {
  eventId: string;
  eventName: string | null;
  role: AttemptProducerRole | null;
  occurredAt: number;
  receivedAt: number;
}
export interface AttemptEvaluation {
  state: 'pending' | 'completed' | 'failed' | 'unknown';
  diagnostic: 'conflicting_terminal' | 'late_evidence' | 'late_start' | null;
  completedAt: number | null;
  completedWithinWindow: boolean;
  observationEndsAt: number;
  correctionEndsAt: number;
  nextEvaluationAt: number | null;
  assignedEventIds: string[];
  milestones: { eventId: string; key: string }[];
}
/** Input facts already share one authenticated operation namespace/hash/key/environment. */
export function evaluateAttempt(input: {
  start: AttemptFact;
  facts: readonly AttemptFact[];
  asOf: number;
  tracking: {
    observationSeconds: number;
    correctionSeconds: number;
    rules: WorkflowTrackingRules;
  };
}): AttemptEvaluation {
  const { start, facts, asOf, tracking } = input;
  const observationEndsAt =
    start.occurredAt + tracking.observationSeconds * 1000;
  const correctionEndsAt =
    observationEndsAt + tracking.correctionSeconds * 1000;
  const timely = facts.filter(
    (f) => f.receivedAt <= correctionEndsAt && f.occurredAt <= correctionEndsAt,
  );
  const eligible = timely
    .filter((f) => f.occurredAt <= asOf && f.receivedAt <= asOf)
    .toSorted(
      (a, b) =>
        a.occurredAt - b.occurredAt || a.eventId.localeCompare(b.eventId, 'en'),
    );
  const milestoneFacts = eligible.filter(
    (f) => f.occurredAt >= start.occurredAt,
  );
  const success = milestoneFacts.find(
    (f) =>
      f.role === 'terminal' && f.eventName === tracking.rules.success.eventName,
  );
  const failure = milestoneFacts.find(
    (f) =>
      f.role === 'terminal' &&
      f.eventName === tracking.rules.failure?.eventName,
  );
  const conflict = success !== undefined && failure !== undefined;
  const state = conflict
    ? 'unknown'
    : success
      ? 'completed'
      : failure
        ? 'failed'
        : asOf >= observationEndsAt
          ? 'unknown'
          : 'pending';
  const completedAt = !conflict && success ? success.occurredAt : null;
  const milestones = [{ eventId: start.eventId, key: 'start' }];
  for (const rule of tracking.rules.progress) {
    const progress = milestoneFacts.find(
      (f) => f.role === 'progress' && f.eventName === rule.eventName,
    );
    if (progress)
      milestones.push({
        eventId: progress.eventId,
        key: `progress:${rule.stepKey}`,
      });
  }
  if (success) milestones.push({ eventId: success.eventId, key: 'success' });
  if (failure) milestones.push({ eventId: failure.eventId, key: 'failure' });
  const next = [
    observationEndsAt,
    correctionEndsAt,
    ...timely.flatMap((f) => [f.occurredAt, f.receivedAt]),
  ].filter((at) => at > asOf);
  return {
    state,
    completedAt,
    completedWithinWindow:
      completedAt !== null && completedAt <= observationEndsAt,
    diagnostic: conflict
      ? 'conflicting_terminal'
      : start.receivedAt > correctionEndsAt
        ? 'late_start'
        : timely.length < facts.length
          ? 'late_evidence'
          : null,
    observationEndsAt,
    correctionEndsAt,
    nextEvaluationAt:
      next.length === 0
        ? null
        : next.reduce(
            (earliest, at) => Math.min(earliest, at),
            Number.POSITIVE_INFINITY,
          ),
    assignedEventIds: [
      ...new Set([start.eventId, ...eligible.map((f) => f.eventId)]),
    ],
    milestones,
  };
}
