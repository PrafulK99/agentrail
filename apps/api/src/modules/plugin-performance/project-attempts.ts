import { createHash, randomUUID } from 'node:crypto';
import { workflowTrackingRulesSchema } from '@agentrail/contracts';
import { InvariantViolationError } from '../../errors/index.js';
import {
  evaluateAttempt,
  type AttemptFact,
  type AttemptEvaluation,
} from './evaluate-attempt.js';
import type * as repository from './projection-repository.js';

export type ProjectionFact = Awaited<
  ReturnType<typeof repository.factsForWork>
>[number];
export type PinnedAttempt = Awaited<
  ReturnType<typeof repository.attemptsForWork>
>[number];
export type TrackingVersion = Awaited<
  ReturnType<typeof repository.configurationsForWork>
>[number];
export interface ProjectedAttempt {
  id: string;
  workflowId: string;
  tracking: TrackingVersion;
  attemptKey: string;
  start: ProjectionFact;
  evaluation: AttemptEvaluation;
}
export function operationKey(f: {
  namespace_id: string | null;
  environment: string;
  hash_key_id: string | null;
  operation_hash: string | null;
}) {
  return JSON.stringify([
    f.namespace_id,
    f.environment,
    f.hash_key_id,
    f.operation_hash,
  ]);
}
function factView(f: ProjectionFact): AttemptFact {
  return {
    eventId: f.event_id,
    eventName: f.event_name,
    role: f.role,
    occurredAt: f.occurred_at.getTime(),
    receivedAt: f.received_at.getTime(),
  };
}
export function projectAttempts(input: {
  facts: ProjectionFact[];
  existing: PinnedAttempt[];
  configurations: TrackingVersion[];
  asOf: Date;
  maxAssignments: number;
}): ProjectedAttempt[] | null {
  const byOperation = new Map<string, ProjectionFact[]>();
  const byId = new Map<string, ProjectionFact>();
  for (const fact of input.facts) {
    const key = operationKey(fact);
    const group = byOperation.get(key) ?? [];
    group.push(fact);
    byOperation.set(key, group);
    byId.set(fact.event_id, fact);
  }
  const configs = new Map(input.configurations.map((v) => [v.id, v]));
  const pinned = new Map<
    string,
    {
      id: string;
      workflowId: string;
      tracking: TrackingVersion;
      start: ProjectionFact;
      attemptKey: string;
    }
  >();
  for (const attempt of input.existing) {
    const tracking = configs.get(attempt.tracking_version_id);
    const start = byId.get(attempt.start_event_id);
    if (!tracking || !start)
      throw new InvariantViolationError(
        'An attempt lost its pinned configuration or start evidence.',
      );
    pinned.set(`${attempt.workflow_id}:${operationKey(attempt)}`, {
      id: attempt.id,
      workflowId: attempt.workflow_id,
      tracking,
      start,
      attemptKey: attempt.attempt_key,
    });
  }
  const byNamespace = new Map<string, Map<string, TrackingVersion[]>>();
  // The repository orders versions newest first. Read one active version per workflow,
  // then match its start rule; an obsolete rule must never become a fallback.
  for (const tracking of input.configurations) {
    if (tracking.workflow_deleted_at !== null) continue;
    const workflows =
      byNamespace.get(tracking.namespace_id) ??
      new Map<string, TrackingVersion[]>();
    const versions = workflows.get(tracking.workflow_id) ?? [];
    versions.push(tracking);
    workflows.set(tracking.workflow_id, versions);
    byNamespace.set(tracking.namespace_id, workflows);
  }
  for (const [key, facts] of byOperation) {
    for (const start of facts) {
      if (start.role !== 'start' || start.namespace_id === null) continue;
      const workflows = byNamespace.get(start.namespace_id);
      if (!workflows) continue;
      const at = Math.min(
        start.occurred_at.getTime(),
        start.received_at.getTime(),
      );
      for (const [workflowId, versions] of workflows) {
        const identity = `${workflowId}:${key}`;
        if (pinned.has(identity)) continue;
        const tracking = versions.find((v) => v.effective_at.getTime() <= at);
        if (
          !tracking ||
          workflowTrackingRulesSchema.parse(tracking.rules).start.eventName !==
            start.event_name
        )
          continue;
        pinned.set(identity, {
          id: randomUUID(),
          workflowId,
          tracking,
          start,
          attemptKey: createHash('sha256').update(key).digest('hex'),
        });
      }
    }
  }
  const result: ProjectedAttempt[] = [];
  let assignments = 0;
  for (const attempt of pinned.values()) {
    const facts = byOperation.get(operationKey(attempt.start));
    if (!facts)
      throw new InvariantViolationError(
        'An attempt has no operation evidence.',
      );
    const evaluation = evaluateAttempt({
      start: factView(attempt.start),
      facts: facts.map(factView),
      asOf: input.asOf.getTime(),
      tracking: {
        observationSeconds: attempt.tracking.observation_seconds,
        correctionSeconds: attempt.tracking.correction_seconds,
        rules: workflowTrackingRulesSchema.parse(attempt.tracking.rules),
      },
    });
    assignments += evaluation.assignedEventIds.length;
    if (assignments > input.maxAssignments) return null;
    result.push({ ...attempt, evaluation });
  }
  return result;
}
