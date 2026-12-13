import type { SimulationEfficiency } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { levelsOf, panelPeriods, periodNotes } from './heat-map';

type Cell = SimulationEfficiency['cells'][number];

const claude = '01a1c37f-0000-7000-8000-00000000c1a0';
const codex = '01a1c37f-0000-7000-8000-00000000c0de';
const cell = (
  scenarioId: string,
  agentModelId: string,
  medianSteps: number,
  workflowAsk = true,
): Cell => ({
  scenarioId,
  agentModelId,
  workflowAsk,
  doneRuns: 6,
  medianSteps,
});

describe('heat-map shades', () => {
  // Fails if someone shades every cell on one scale: Codex's lighter asks
  // would look heavy beside Claude Code's, comparing two agents (O4), or a
  // choice would be shaded against a job.
  it('shades each ask against its own column and group only', () => {
    const cells = [
      cell('ask-a', claude, 4),
      cell('ask-b', claude, 12),
      cell('ask-a', codex, 20),
      cell('ask-b', codex, 30),
      cell('ask-c', codex, 2, false),
    ];
    const levels = levelsOf(cells);

    expect(cells.map((one) => levels.get(one))).toEqual([0, 4, 0, 4, 0]);
  });

  // Fails if someone shades a cell with no done run, or lets it into its
  // column's scale: an ask no run finished is blank, and its
  // missing median must not move the other asks' shades.
  it('leaves an ask with no done run blank, outside its column’s scale', () => {
    const blank: Cell = {
      ...cell('ask-c', claude, 0),
      doneRuns: 0,
      medianSteps: null,
    };
    const cells = [cell('ask-a', claude, 4), cell('ask-b', claude, 12), blank];
    const levels = levelsOf(cells);

    expect(cells.map((one) => levels.get(one))).toEqual([0, 4, undefined]);
  });
});

describe('the panel’s periods', () => {
  // Fails if someone draws a period with no done run as zero, merges two
  // series into one line (the older one's median and count vanish), drops
  // a point's count, hides a harness change that came with a new series,
  // or puts a Fixed marker in the wrong week.
  it('keeps each series apart, with counts, gaps, a new series and a fix', () => {
    const point = (
      period: string,
      modelServed: string,
      doneRuns = 3,
      harness = '2.1.0',
    ) => ({
      scenarioId: 'ask-a',
      scenarioVersionId: '01a1c37f-0000-7000-8000-000000000001',
      scenarioVersion: 1,
      agentModelId: claude,
      workflowVersionId: null,
      modelServed,
      period,
      doneRuns,
      lastEndedAt: period,
      medianSteps: 5,
      medianTotalTokens: null,
      harnessVersions: [harness],
      pageReadsWithoutBytes: false,
    });
    const panel = panelPeriods(
      [
        point('2026-11-02T00:00:00.000Z', 'claude-opus-5-5'),
        // Both series ran in the week of the 16th.
        point('2026-11-16T00:00:00.000Z', 'claude-opus-5-5', 2),
        // The new model came with a new harness.
        point('2026-11-16T00:00:00.000Z', 'claude-opus-5-6', 4, '2.2.0'),
      ],
      'ask-a',
      claude,
      'week',
      [
        {
          scenarioId: 'ask-a',
          agentModelId: claude,
          recommendationId: 'rec-fixed',
          fixedAt: '2026-11-25T09:00:00.000Z',
        },
      ],
    );
    const [older, newer] = panel.series.map((one) => one.key);

    expect(panel.series).toHaveLength(2);
    expect(
      panel.periods.map((one, index) => [
        one.period,
        older === undefined ? null : (one.points[older]?.doneRuns ?? null),
        newer === undefined ? null : (one.points[newer]?.doneRuns ?? null),
        periodNotes(panel, index, (id) =>
          id === 'rec-fixed' ? 'Quickstart' : undefined,
        ),
      ]),
    ).toEqual([
      ['2026-11-02T00:00:00.000Z', 3, null, { [String(older)]: '3 runs' }],
      ['2026-11-09T00:00:00.000Z', null, null, {}],
      [
        '2026-11-16T00:00:00.000Z',
        2,
        4,
        {
          [String(older)]: '2 runs',
          [String(newer)]:
            '4 runs · Counted separately from here: a new scenario version, workflow version or model (claude-opus-5-6) · Agent version 2.2.0 from here',
        },
      ],
      // Fixed on a Wednesday: the week from Monday the 23rd, past the last point.
      ['2026-11-23T00:00:00.000Z', null, null, {}],
    ]);
    expect(panel.periods.at(-1)?.fixed).toEqual(['rec-fixed']);
  });
});
