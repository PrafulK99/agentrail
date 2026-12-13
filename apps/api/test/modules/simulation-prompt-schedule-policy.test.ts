import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  allocateRuns,
  startOfCurrentPeriod,
  starterForLanguages,
} from '../../src/modules/simulations/prompt-schedule-policy.js';

/**
 * Where a workspace's period starts, which decides whether its scenarios are
 * due again. Table-driven: one rule over the two cadences.
 *
 * What would make this fail in production: a period taken in the server's
 * local time, so scenarios run again at a different hour than everyone was
 * told, or a week that starts on Sunday instead of Monday. The process runs
 * in India's time zone here, so a period taken in local time fails even on a
 * machine set to UTC.
 */
describe('the start of the current period', () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'Asia/Kolkata';
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  const cases: ReadonlyArray<
    readonly [string, 'daily' | 'weekly', string, string]
  > = [
    [
      'a day, late',
      'daily',
      '2026-10-07T23:59:59.000Z',
      '2026-10-07T00:00:00.000Z',
    ],
    [
      'a day, at midnight',
      'daily',
      '2026-10-07T00:00:00.000Z',
      '2026-10-07T00:00:00.000Z',
    ],
    [
      'a week, on a Wednesday',
      'weekly',
      '2026-10-07T10:00:00.000Z',
      '2026-10-05T00:00:00.000Z',
    ],
    [
      'a week, on its Monday',
      'weekly',
      '2026-10-05T00:00:00.000Z',
      '2026-10-05T00:00:00.000Z',
    ],
    [
      'a week, on its Sunday',
      'weekly',
      '2026-10-11T23:59:59.000Z',
      '2026-10-05T00:00:00.000Z',
    ],
    [
      'a week across a month',
      'weekly',
      '2026-11-01T08:00:00.000Z',
      '2026-10-26T00:00:00.000Z',
    ],
  ];

  it.each(cases)('%s', (_name, cadence, now, start) => {
    expect(startOfCurrentPeriod(new Date(now), cadence).toISOString()).toBe(
      start,
    );
  });
});

/**
 * How a tick's room is spent on due pairs. Table-driven: one rule.
 *
 * What would make this fail in production: room given in read order, so one
 * Mailer scenario with many runs left takes the whole top-up while another
 * scenario on Codex gets none that half hour.
 */
describe('spending the room on due pairs', () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      ReadonlyArray<{ id: string; runs: number; missing: number }>,
      number,
      ReadonlyArray<readonly [string, number]>,
    ]
  > = [
    [
      'every pair gets its first run before any gets its second',
      [
        { id: 'welcome-email/opus', runs: 0, missing: 3 },
        { id: 'welcome-email/codex', runs: 0, missing: 3 },
        { id: 'domain-setup/opus', runs: 0, missing: 3 },
      ],
      4,
      [
        ['welcome-email/opus', 2],
        ['welcome-email/codex', 1],
        ['domain-setup/opus', 1],
      ],
    ],
    [
      'a pair with runs this period waits for the others',
      [
        { id: 'welcome-email/opus', runs: 1, missing: 2 },
        { id: 'welcome-email/codex', runs: 0, missing: 3 },
      ],
      1,
      [['welcome-email/codex', 1]],
    ],
    [
      'room left over when every pair is full',
      [{ id: 'welcome-email/opus', runs: 0, missing: 1 }],
      16,
      [['welcome-email/opus', 1]],
    ],
  ];

  it.each(cases)('%s', (_name, pairs, room, given) => {
    expect(
      allocateRuns(pairs, room).map(({ pair, runs }) => [pair.id, runs]),
    ).toEqual(given);
  });
});

/**
 * The starter a scenario with no workflow starts from when every registry
 * entry is prepared. Fails if someone always takes the default or uses
 * registry order in place of the language and name rules.
 */
describe('the starter for a product with no workflow', () => {
  const registry = [
    { name: 'web', tags: ['TypeScript', 'NodeJS'], isDefault: true },
    { name: 'python-z', tags: ['Python'], isDefault: false },
    { name: 'python-a', tags: ['Python'], isDefault: false },
    { name: 'go', tags: ['Golang'], isDefault: false },
    { name: 'rails', tags: ['Ruby'], isDefault: false },
  ].map((starter) => ({ ...starter, id: starter.name }));

  it.each([
    ['TypeScript, then Python', ['TypeScript', 'Python'], 'web'],
    ['Python', ['Python'], 'python-a'],
    ['Node, as a registry names it', ['node.js'], 'web'],
    ['Golang', ['Golang'], 'go'],
    ['a language no starter has, then Ruby', ['.NET', 'Ruby'], 'rails'],
    ['none', [], 'web'],
  ])('%s', (_case, languages, name) => {
    expect(starterForLanguages(registry, languages)?.name).toBe(name);
    expect(starterForLanguages([...registry].reverse(), languages)?.name).toBe(
      name,
    );
  });

  it('is undefined with no starter prepared', () => {
    expect(starterForLanguages([], ['TypeScript'])).toBeUndefined();
  });
});
