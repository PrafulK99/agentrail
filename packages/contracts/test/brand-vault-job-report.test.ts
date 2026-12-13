import { describe, expect, it } from 'vitest';

import { jobReportSchema } from '../src/index.js';

/**
 * The job report's schema, which the recorder's `report` tool parses with,
 * so what it refuses is what the attempt agent is told to fix
 * (explore-attempts LLD §6.5): each ending holds what it must.
 */

// Mailer's "send an email" on its API, as an attempt would report it.
const step = {
  action: 'read the API reference for sending an email',
  where: 'mailer.test/docs/api-reference/emails/send-email',
  saw: 'POST /emails; requires from, to, subject',
  event: { file: 'network', seq: 12 },
  found: {
    kind: 'request',
    method: 'POST',
    host: 'api.mailer.test',
    path: '/emails',
  },
};
const report = (overrides: Record<string, unknown> = {}) => ({
  result: 'located',
  steps: [step],
  outcome: null,
  stoppedReason: null,
  stoppedBy: null,
  notMadeReason: null,
  notMadeBecause: null,
  endedEvent: null,
  neededFirst: null,
  leftBehind: [],
  waitUntil: null,
  ...overrides,
});

const problemsOf = (input: unknown) => {
  const parsed = jobReportSchema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path);
};

describe('the job report', () => {
  // Each row fails if someone drops that ending's rule: the agent would not
  // be told, and a report the workflow writer cannot use would be kept.
  it.each([
    {
      name: 'a done report with no outcome',
      input: report({ result: 'done' }),
      problems: [['outcome']],
    },
    {
      name: 'a located report with no found path',
      input: report({ steps: [{ ...step, found: null }] }),
      problems: [['steps']],
    },
    {
      name: 'a stopped report with no reason',
      input: report({
        result: 'stopped',
        stoppedBy: 'Upgrade to send broadcasts',
        endedEvent: { file: 'network', seq: 14 },
      }),
      problems: [['stoppedReason']],
    },
    {
      name: 'a not-made report that does not say why or what showed it',
      input: report({
        result: 'not_made',
        steps: [],
        endedEvent: { file: 'stream', seq: 9 },
      }),
      problems: [['notMadeReason'], ['notMadeBecause']],
    },
  ])('refuses $name', ({ input, problems }) => {
    expect(problemsOf(input)).toEqual(problems);
  });

  it('takes a located report whose step found the path', () => {
    expect(problemsOf(report())).toEqual([]);
  });
});
