import { describe, expect, it } from 'vitest';
import {
  evaluateAttempt,
  type AttemptFact,
} from '../../../src/modules/plugin-performance/evaluate-attempt.js';
const start = {
  eventId: 'start',
  eventName: 'job.started',
  role: 'start',
  occurredAt: 100_000,
  receivedAt: 100_000,
} satisfies AttemptFact;
const tracking = {
  observationSeconds: 10,
  correctionSeconds: 20,
  rules: {
    start: { eventName: 'job.started' },
    success: { eventName: 'job.completed' },
    failure: { eventName: 'job.failed' },
    progress: [{ stepKey: 'send', eventName: 'job.sent' }],
  },
};
const fact = (
  eventId: string,
  eventName: string,
  role: AttemptFact['role'],
  occurredAt: number,
  receivedAt: number = occurredAt,
): AttemptFact => ({ eventId, eventName, role, occurredAt, receivedAt });

describe('exact-operation attempt evaluation', () => {
  // Fails if a tool error or an unprivileged event name is treated as a backend outcome.
  it('uses granted terminal facts, and records each progress milestone once while retaining assignments', () => {
    const result = evaluateAttempt({
      start,
      tracking,
      asOf: 109_000,
      facts: [
        start,
        fact('tool-error', 'mcp.error', 'progress', 102_000),
        fact('spoofed-success', 'job.completed', 'progress', 103_000),
        fact('sent-first', 'job.sent', 'progress', 104_000),
        fact('sent-retry', 'job.sent', 'progress', 105_000),
      ],
    });
    expect(result.state).toBe('pending');
    expect(result.completedAt).toBeNull();
    expect(result.milestones).toEqual([
      { eventId: 'start', key: 'start' },
      { eventId: 'sent-first', key: 'progress:send' },
    ]);
    expect(result.assignedEventIds).toEqual([
      'start',
      'tool-error',
      'spoofed-success',
      'sent-first',
      'sent-retry',
    ]);
  });

  // Fails if correction eligibility uses processing time, or eventual completion rewrites the fixed-window numerator.
  it.each([
    {
      label: 'accepted before the horizon, processed after it',
      occurred: 108_000,
      received: 125_000,
      state: 'completed',
      within: true,
      diagnostic: null,
    },
    {
      label: 'occurred after observation',
      occurred: 115_000,
      received: 125_000,
      state: 'completed',
      within: false,
      diagnostic: null,
    },
    {
      label: 'accepted after correction',
      occurred: 108_000,
      received: 135_000,
      state: 'unknown',
      within: false,
      diagnostic: 'late_evidence',
    },
  ])('$label', ({ occurred, received, state, within, diagnostic }) => {
    const result = evaluateAttempt({
      start,
      tracking,
      asOf: 150_000,
      facts: [
        fact('success', 'job.completed', 'terminal', occurred, received),
        start,
      ],
    });
    expect(result).toMatchObject({
      state,
      completedWithinWindow: within,
      diagnostic,
      nextEvaluationAt: null,
    });
  });

  // Fails if success wins over conflicting authoritative failure or future evidence is credited early.
  it('keeps conflicting outcomes unresolved and waits for future event time', () => {
    const success = fact('success', 'job.completed', 'terminal', 108_000);
    const failure = fact('failure', 'job.failed', 'terminal', 109_000);
    expect(
      evaluateAttempt({
        start,
        tracking,
        asOf: 112_000,
        facts: [start, success, failure],
      }),
    ).toMatchObject({
      state: 'unknown',
      diagnostic: 'conflicting_terminal',
      completedWithinWindow: false,
    });
    expect(
      evaluateAttempt({
        start,
        tracking,
        asOf: 105_000,
        facts: [start, success],
      }),
    ).toMatchObject({
      state: 'pending',
      completedAt: null,
      nextEvaluationAt: 108_000,
    });
  });

  // Fails if a quiet attempt stays pending forever or expires before its observation boundary.
  it('schedules quiet attempts through observation and correction without new data', () => {
    expect(
      evaluateAttempt({ start, tracking, asOf: 109_999, facts: [start] }),
    ).toMatchObject({ state: 'pending', nextEvaluationAt: 110_000 });
    expect(
      evaluateAttempt({ start, tracking, asOf: 110_000, facts: [start] }),
    ).toMatchObject({ state: 'unknown', nextEvaluationAt: 130_000 });
    expect(
      evaluateAttempt({ start, tracking, asOf: 130_000, facts: [start] }),
    ).toMatchObject({ state: 'unknown', nextEvaluationAt: null });
  });
});
