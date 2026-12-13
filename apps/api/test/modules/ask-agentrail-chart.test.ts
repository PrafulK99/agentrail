import { describe, expect, it } from 'vitest';

import { result } from '../../src/modules/agent-tools/tool-kit.js';
import { outcomeText } from '../../src/modules/agent-tools/tool-call.js';
import {
  chartTool,
  checkChart,
  numbersOf,
} from '../../src/modules/ask-agentrail/chart.js';

/** A catalog result as the answer job saves it. */
function saved(summary: string, data: object) {
  return {
    toolUseId: 'toolu_1',
    ok: true,
    summary,
    content: outcomeText(result(summary, data)),
  };
}

/** Northwind Coffee's runs of September, as the runs summary returns them. */
const september = saved('236 simulation runs.', {
  runs: 236,
  statuses: { finished: 181, couldnt_start: 49, failed: 6 },
  spend: { usd: '41.27', unpricedRuns: 3 },
});

function bar(values: number[], unit: 'count' | 'usd' = 'count') {
  return {
    kind: 'bar',
    title: 'Runs by how they ended',
    scope: '1–30 Sep 2026 · 236 runs',
    unit,
    categories: values.map((_, index) => `Status ${String(index)}`),
    series: [{ label: 'Runs', values }],
  };
}

describe("Ask Agentrail's chart check", () => {
  // Fails if someone removes the number check: a chart would show a number
  // the chat typed, such as 182 for 181.
  it('refuses a value no result of the answer returned', () => {
    const outcome = checkChart(bar([182, 49, 6]), numbersOf([september]));
    expect(outcome).toEqual({
      ok: false,
      content:
        '182 is not a number any result of this answer returned. Give each value exactly as a result gave it, or say the numbers in words.',
    });
    expect(checkChart(bar([181, 49, 6]), numbersOf([september])).ok).toBe(true);
  });

  // Fails if someone reads only JSON numbers: money and token counts are
  // decimal strings in results, so no spend could ever be charted.
  it('accepts a value a result gave as a decimal string', () => {
    const october = saved('211 simulation runs.', {
      spend: { usd: '38.5' },
    });
    expect(
      checkChart(bar([41.27, 38.5], 'usd'), numbersOf([september, october])).ok,
    ).toBe(true);
  });

  // Fails if someone gives the model the named contract schema: it becomes a
  // $ref, and Anthropic refuses every request whose tool input has no type.
  it('gives the model an object schema', () => {
    expect(chartTool.inputSchema.type).toBe('object');
  });

  // Fails if someone loosens the link rule: text from a scanned site could
  // steer the chat into a link that looks like a page of the app but opens
  // another site in the same tab, as browsers read `/\host` as a host.
  it('refuses a link that leaves the app', () => {
    const link = (path: string) =>
      checkChart(
        { ...bar([181, 49, 6]), link: { label: 'Executions', path } },
        numbersOf([september]),
      ).ok;
    expect(link('/executions')).toBe(true);
    expect(link('/\\attacker.example/login')).toBe(false);
    expect(link('//attacker.example/login')).toBe(false);
  });
});
