import { describe, expect, it } from 'vitest';

import {
  recommendationLastPassSchema,
  recommendationTruthSchema,
} from '../src/index.js';

/**
 * Mailer's `POST /emails` answering `422 validation_error` (labelled example,
 * not captured): Codex × GPT-6.1 hit it in all three runs that reached the
 * step, Claude Code × Opus in two of three, Cursor in none of three. The ids
 * are placeholders for uuidv7 ids.
 */
const codex = '01960000-0000-7000-8000-0000000000d1';
const claudeCode = '01960000-0000-7000-8000-0000000000d2';
const cursor = '01960000-0000-7000-8000-0000000000d3';

const lastPass = {
  pairs: [
    { agentModelId: codex, reached: 3, hit: 3 },
    { agentModelId: claudeCode, reached: 3, hit: 2 },
    { agentModelId: cursor, reached: 3, hit: 0 },
  ],
  daysSeen: 5,
  choices: [],
  choseProduct: [],
  step: null,
  reachedBy: [],
  productName: 'Mailer',
  topic: null,
  request: 'POST /emails',
  reply: { status: 422, text: '{"name":"validation_error"}' },
  quote: null,
};

describe('recommendationLastPassSchema', () => {
  it('accepts a pass whose counts agree', () => {
    expect(recommendationLastPassSchema.safeParse(lastPass).success).toBe(true);
  });

  // Fails if someone drops a refinement: the affects line and Fixed read
  // these counts, so a pair hitting more runs than reached would state an
  // untrue "5 of 4 tries".
  it.each([
    [
      'a pair hitting more runs than reached the place',
      { pairs: [{ agentModelId: codex, reached: 4, hit: 5 }] },
      ['pairs', 0, 'hit'],
    ],
    [
      'a pair appearing twice',
      {
        pairs: [
          { agentModelId: codex, reached: 3, hit: 3 },
          { agentModelId: codex, reached: 3, hit: 2 },
        ],
      },
      ['pairs', 1, 'agentModelId'],
    ],
    ['a negative count', { daysSeen: -1 }, ['daysSeen']],
  ])('refuses %s', (_name, change, path) => {
    const result = recommendationLastPassSchema.safeParse({
      ...lastPass,
      ...change,
    });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([path]);
  });
});

describe('recommendationTruthSchema', () => {
  // Fails if someone loosens the verdict: the shown predicate reads
  // `truth->>'verdict' = 'proven'`, so any other spelling hides or shows a row
  // by accident.
  it('refuses a verdict other than proven or not proven', () => {
    expect(
      recommendationTruthSchema.safeParse({
        route: 'capability',
        vaultVersionId: codex,
        verdict: 'likely',
        scenarioVersionId: claudeCode,
        capabilityKey: 'send-email',
        factIds: [],
      }).success,
    ).toBe(false);
  });
});
