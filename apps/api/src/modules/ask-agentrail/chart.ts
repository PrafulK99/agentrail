import {
  chartInputSchema,
  chartSchema,
  type Chart,
  type toolResultPayloadSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';

import type { ModelTool } from '../../ports/ask-agentrail-model.js';
import { jsonSchemaOf } from './catalog-access.js';

/**
 * `show_chart`: the chat's third
 * tool, beside the two over the catalog. It reads nothing and changes
 * nothing; its call, saved in the reply, is the chart, and its result says
 * whether the person sees it. A chart is shown only when every value in it
 * is a number a result of the same answer returned, so a chart never shows a
 * number the chat made up or misread.
 *
 * PURE: no database, no clock.
 */

export const SHOW_CHART = 'show_chart';

export const chartTool: ModelTool = {
  name: SHOW_CHART,
  description:
    "Shows the person a chart inside your answer, after the text you wrote before this call. Use it when a picture makes a comparison, a share of a whole or a change over time clearer than words. Every value must be a number one of this answer's operations returned, written exactly as it returned it: a rate stays 0.38 with unit share, money stays 41.27 with unit usd. One value, or nothing counted, needs no chart. Link the page that shows the full data.",
  inputSchema: jsonSchemaOf(chartInputSchema),
};

type SavedResult = z.output<typeof toolResultPayloadSchema>;

const DECIMAL = /^-?\d+(\.\d+)?$/u;

function collect(value: unknown, into: Set<number>): void {
  if (typeof value === 'number') {
    into.add(value);
  } else if (typeof value === 'string') {
    // Money and token counts are decimal strings in results.
    if (DECIMAL.test(value)) into.add(Number(value));
  } else if (Array.isArray(value)) {
    for (const item of value) collect(item, into);
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collect(item, into);
  }
}

/**
 * Every number in the data of the answer's catalog results that succeeded.
 * Only a catalog result carries a summary, and its content is the summary, a
 * blank line and the data as JSON (`outcomeText`); docs pages carry none and
 * hold no data to chart.
 */
export function numbersOf(results: readonly SavedResult[]): Set<number> {
  const numbers = new Set<number>();
  for (const result of results) {
    if (!result.ok || result.summary === undefined) continue;
    collect(
      JSON.parse(result.content.slice(result.summary.length + 2)),
      numbers,
    );
  }
  return numbers;
}

/** What the model reads back for one `show_chart` call. */
export function checkChart(
  input: unknown,
  numbers: ReadonlySet<number>,
):
  | { readonly ok: true; readonly content: string; readonly chart: Chart }
  | { readonly ok: false; readonly content: string } {
  const parsed = chartSchema.safeParse(input);
  if (!parsed.success) return { ok: false, content: parsed.error.message };
  const values = parsed.data.series.flatMap((series) =>
    series.values.filter((value) => value !== null),
  );
  const unknown = values.find((value) => !numbers.has(value));
  if (unknown !== undefined)
    return {
      ok: false,
      content: `${String(unknown)} is not a number any result of this answer returned. Give each value exactly as a result gave it, or say the numbers in words.`,
    };
  if (values.length < 2 || values.every((value) => value === 0))
    return {
      ok: false,
      content: 'This data has no chart to show: say it in words.',
    };
  return {
    ok: true,
    content: 'Shown to the person, after the text you wrote before it.',
    chart: parsed.data,
  };
}
