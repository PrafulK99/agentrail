import { expect, it } from 'vitest';
import { evaluateAttempt } from '../../src/modules/plugin-performance/evaluate-attempt.js';
import {
  matchJourney,
  type AlertJob,
} from '../../src/modules/journey-alerts/matcher.js';
import { attemptForAlerts } from '../../src/modules/journey-alerts/attempts.js';
import { baseEvent } from '../support/journey-paired-fixture.js';

const job: AlertJob = {
  workflowId: 'delivery',
  workflowVersionId: 'delivery-version',
  steps: [{ key: 'send', title: 'Send', cites: [], alternatives: [] }],
};
const minute = 60_000;
const start = {
  eventId: baseEvent.id,
  eventName: 'started',
  role: 'start',
  occurredAt: 0,
  receivedAt: 0,
} as const;
function matchAt(minutes: number, success: boolean) {
  const attempt = evaluateAttempt({
    start,
    asOf: minutes * minute,
    tracking: {
      observationSeconds: 1800,
      correctionSeconds: 1800,
      rules: {
        start: { eventName: 'started' },
        success: { eventName: 'sent' },
        failure: { eventName: 'rejected' },
        progress: [],
      },
    },
    facts: success
      ? [
          start,
          {
            eventId: 'end',
            eventName: 'sent',
            role: 'terminal',
            occurredAt: 58 * minute,
            receivedAt: 58 * minute,
          },
        ]
      : [start],
  });
  return matchJourney(
    {
      actorName: null,
      steps: [
        {
          ...baseEvent,
          http: null,
          resource: { serviceName: 'example.com', serviceInstanceId: null },
        },
      ],
    },
    [job],
    [
      attemptForAlerts({
        workflowId: job.workflowId,
        startEventId: start.eventId,
        state: attempt.state,
        nextEvaluationAt:
          attempt.nextEvaluationAt === null
            ? null
            : new Date(attempt.nextEvaluationAt),
      }),
    ],
  );
}

// Fails if the pass publishes a provisional stop before projection closes correction.
it('waits at 35 minutes and finishes at 61 after success at 58 without naming a stop', () => {
  expect(matchAt(35, false)).toEqual({ kind: 'evaluate_later' });
  // A contradictory terminal fact can still change the result until 60.
  expect(matchAt(59, true)).toEqual({ kind: 'evaluate_later' });
  expect(matchAt(61, true)).toEqual({
    kind: 'evaluated',
    outcomes: [
      {
        kind: 'job',
        workflowId: job.workflowId,
        workflowVersionId: job.workflowVersionId,
        result: 'finished',
      },
    ],
  });
});
// Fails if a final unknown keeps the journey pending forever.
it('records a single quiet stop when correction closes without evidence', () => {
  expect(matchAt(61, false)).toMatchObject({
    kind: 'evaluated',
    outcomes: [{ result: 'stopped', answer: 'unknown' }],
  });
});

// Documents deferral semantics: an unknown attempt with a scheduled evaluation
// still defers the whole journey (even beside another finished job or while
// projection catches up past the deadline) until projection clears `nextEvaluationAt`.
it('defers a journey with a provisional unknown attempt beside another finished job until projection clears nextEvaluationAt', () => {
  const otherJob: AlertJob = {
    workflowId: 'other',
    workflowVersionId: 'other-version',
    steps: [{ key: 'done', title: 'Done', cites: [], alternatives: [] }],
  };
  const step = {
    ...baseEvent,
    http: null,
    resource: { serviceName: 'example.com', serviceInstanceId: null },
  };
  const otherStart = { ...step, id: 'other-start' };
  const overdue = attemptForAlerts({
    workflowId: job.workflowId,
    startEventId: start.eventId,
    state: 'unknown',
    nextEvaluationAt: new Date(0),
  });
  const finished = attemptForAlerts({
    workflowId: otherJob.workflowId,
    startEventId: otherStart.id,
    state: 'completed',
    nextEvaluationAt: null,
  });
  expect(
    matchJourney(
      { actorName: null, steps: [step, otherStart] },
      [job, otherJob],
      [overdue, finished],
    ),
  ).toEqual({ kind: 'evaluate_later' });

  const settled = attemptForAlerts({
    workflowId: job.workflowId,
    startEventId: start.eventId,
    state: 'unknown',
    nextEvaluationAt: null,
  });
  expect(
    matchJourney(
      { actorName: null, steps: [step, otherStart] },
      [job, otherJob],
      [settled, finished],
    ),
  ).toMatchObject({
    kind: 'evaluated',
    outcomes: [
      { workflowId: job.workflowId, result: 'stopped', answer: 'unknown' },
      { workflowId: otherJob.workflowId, result: 'finished' },
    ],
  });
});
