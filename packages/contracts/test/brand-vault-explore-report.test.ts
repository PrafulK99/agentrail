import { describe, expect, it } from 'vitest';

import { exploreReportSchema } from '../src/index.js';

/**
 * The explore report's schema, which the recorder's `report` tool parses
 * with, so what it refuses is what the explorer is told to fix
 * (explore-attempts LLD §5.5): a section rests on the page-log line where it
 * was opened, and a stopped or not-made report says why.
 */

const report = (overrides: Record<string, unknown> = {}) => ({
  result: 'done',
  sections: [
    {
      name: 'Pricing',
      url: 'https://mailer.test/pricing',
      line: null,
      purpose: 'the plans and what each costs',
      canDo: [{ text: 'compare the plans', control: 'tab "Monthly"' }],
      needsPlan: false,
      event: { file: 'pages', seq: 3 },
    },
  ],
  tools: [],
  resources: [],
  prompts: [],
  commands: [],
  cli: null,
  notOpened: [],
  forcedFirst: null,
  stoppedReason: null,
  stoppedBy: null,
  notMadeReason: null,
  endedEvent: null,
  leftBehind: [],
  ...overrides,
});

const problemsOf = (input: unknown) => {
  const parsed = exploreReportSchema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path);
};

describe('the explore report', () => {
  it('takes a section opened in the page log, and refuses one cited from elsewhere', () => {
    expect(problemsOf(report())).toEqual([]);
    const section = report().sections[0];
    expect(
      problemsOf(
        report({
          sections: [{ ...section, event: { file: 'stream', seq: 3 } }],
        }),
      ),
    ).toEqual([['sections', 0, 'event', 'file']]);
  });

  it('refuses a stopped or not-made report that does not say why', () => {
    const ended = { file: 'pages', seq: 2 };
    expect(
      problemsOf(
        report({ result: 'stopped', stoppedBy: 'Upgrade', endedEvent: ended }),
      ),
    ).toEqual([['stoppedReason']]);
    expect(
      problemsOf(report({ result: 'not_made', endedEvent: ended })),
    ).toEqual([['notMadeReason']]);
    expect(
      problemsOf(
        report({
          result: 'not_made',
          notMadeReason: 'signed_out',
          endedEvent: ended,
        }),
      ),
    ).toEqual([]);
  });
});
