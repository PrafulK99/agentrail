import { describe, expect, it } from 'vitest';
import type { SeriesPoint } from './measures';
import { trendLines } from './trend-lines';

const point = (
  period: string,
  showed: number,
  runs: number,
  enoughRuns: boolean,
): SeriesPoint => ({
  period,
  value: runs === 0 ? null : { showed, runs, rate: showed / runs, enoughRuns },
});

describe('trendLines', () => {
  // Fails if a period with too few runs is drawn on the solid line again (a
  // week of one Mailer run reading as a firm 100%), or dropped instead of
  // being drawn dashed beside its neighbours. Also fails if the dashed line is listed in the legend as a second entry for the same pair.
  it('draws Mailer’s low-sample weeks on a dashed line joined to the solid weeks', () => {
    const { series, points } = trendLines([
      {
        id: 'codex',
        label: 'Codex · GPT-6.1',
        points: [
          point('2026-11-02T00:00:00.000Z', 40, 100, true),
          point('2026-11-09T00:00:00.000Z', 1, 1, false),
          point('2026-11-16T00:00:00.000Z', 50, 100, true),
          point('2026-11-23T00:00:00.000Z', 0, 0, false),
        ],
      },
      { id: 'quiet', label: 'Claude Code · Sonnet 5.5', points: [] },
    ]);
    expect(series).toEqual([
      { key: 'codex', label: 'Codex · GPT-6.1', color: 1, inLegend: true },
      {
        key: 'codex:low',
        label: 'Codex · GPT-6.1 · low sample',
        color: 1,
        dashed: true,
        inLegend: false,
      },
    ]);
    expect(points.map((one) => one.values)).toEqual([
      { codex: 40, 'codex:low': 40 },
      { codex: null, 'codex:low': 100 },
      { codex: 50, 'codex:low': 50 },
      { codex: null, 'codex:low': null },
    ]);
    expect(points[1]?.notes?.['codex:low']).toBe('1 of 1 run');
  });

  // Fails if an agent with no period of enough runs is keyed in the legend
  // by its solid line, which draws nothing, instead of its dashed one.
  it('keys a pair with only low-sample weeks by its dashed line', () => {
    const { series } = trendLines([
      {
        id: 'luna',
        label: 'Codex · GPT-6 Luna',
        points: [
          point('2026-11-02T00:00:00.000Z', 1, 1, false),
          point('2026-11-09T00:00:00.000Z', 0, 1, false),
        ],
      },
    ]);
    expect(
      series.filter((one) => one.inLegend !== false).map((one) => one.key),
    ).toEqual(['luna:low']);
  });

  // Fails if the two firm middle weeks are copied onto one dashed line again,
  // so a dashed line is drawn over the solid segment between them.
  it('keeps Mailer’s solid segment between two firm weeks off every dashed line', () => {
    const { series, points } = trendLines([
      {
        id: 'codex',
        label: 'Codex · GPT-6.1',
        points: [
          point('2026-11-02T00:00:00.000Z', 1, 2, false),
          point('2026-11-09T00:00:00.000Z', 40, 100, true),
          point('2026-11-16T00:00:00.000Z', 50, 100, true),
          point('2026-11-23T00:00:00.000Z', 1, 1, false),
        ],
      },
    ]);
    expect(series.map((one) => one.key)).toEqual([
      'codex',
      'codex:low',
      'codex:low:2',
    ]);
    expect(points.map((one) => one.values)).toEqual([
      { codex: null, 'codex:low': 50, 'codex:low:2': null },
      { codex: 40, 'codex:low': 40, 'codex:low:2': null },
      { codex: 50, 'codex:low': null, 'codex:low:2': 50 },
      { codex: null, 'codex:low': null, 'codex:low:2': 100 },
    ]);
  });
});
