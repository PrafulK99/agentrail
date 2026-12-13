import type { Chart } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';
import { chartDrawing } from './chart-shape';

/** Northwind Coffee's runs by agent model, or its final choices. */
function chart(
  kind: 'bar' | 'ring',
  values: number[],
  unit: Chart['unit'] = 'count',
): Chart {
  return {
    kind,
    title: 'Runs by agent model',
    scope: 'October 2026',
    unit,
    categories: values.map((_, index) => `Model ${String(index + 1)}`),
    series: [{ label: 'Runs', values }],
  };
}

// Fails if someone changes how a chart too large for the window is drawn:
// eleven bars would crowd a 400-pixel window, and a ring of six shares would
// run out of chart colours.
describe('how the chat window draws a chart', () => {
  it('draws more than eight bars as the largest seven and the rest together', () => {
    const drawing = chartDrawing(
      chart('bar', [61, 44, 38, 22, 19, 14, 12, 9, 8, 5, 4]),
    );
    expect(drawing).toEqual({
      kind: 'bar',
      bars: [
        { label: 'Model 1', value: 61 },
        { label: 'Model 2', value: 44 },
        { label: 'Model 3', value: 38 },
        { label: 'Model 4', value: 22 },
        { label: 'Model 5', value: 19 },
        { label: 'Model 6', value: 14 },
        { label: 'Model 7', value: 12 },
        { label: '4 others', value: 26, muted: true },
      ],
    });
  });

  // Fails if someone folds separate rates into the rest bar again: two 60%
  // mention rates would show as one 120% bar.
  it('keeps every bar of separate rates, since rates do not add up', () => {
    const rates = [0.9, 0.8, 0.8, 0.7, 0.7, 0.6, 0.6, 0.6, 0.6];
    expect(chartDrawing(chart('bar', rates, 'share'))).toEqual({
      kind: 'bar',
      bars: rates.map((value, index) => ({
        label: `Model ${String(index + 1)}`,
        value,
      })),
    });
  });

  it('draws a ring of more than five shares as bars', () => {
    expect(chartDrawing(chart('ring', [31, 22, 16, 11, 8, 7])).kind).toBe(
      'bar',
    );
    expect(chartDrawing(chart('ring', [38, 27, 19, 16])).kind).toBe('ring');
  });
});
