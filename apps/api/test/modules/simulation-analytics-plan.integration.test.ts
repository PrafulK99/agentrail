import { sql } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  COUNTED_ENDINGS,
  seriesRuns,
} from '../../src/modules/simulation-analytics/rate-repository.js';
import {
  day,
  insertEndedRun,
  insertPair,
  insertMailer,
  insertScenario,
  outcome,
  window,
} from '../support/analytics-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Actual Loops': number;
  readonly 'CTE Name'?: string;
  readonly Plans?: readonly PlanNode[];
}

/**
 * Every join of common table expressions that ran more than once: a relation
 * built from them again for each outer row. A join over a table's index may
 * loop; one over materialized results never needs to.
 */
function rebuiltJoins(node: PlanNode): PlanNode[] {
  const children = node.Plans ?? [];
  const own =
    /Join|Nested Loop/.test(node['Node Type']) &&
    node['Actual Loops'] > 1 &&
    children.some((child) => child['Node Type'] === 'CTE Scan')
      ? [node]
      : [];
  return [...own, ...children.flatMap(rebuiltJoins)];
}

describe('the series every analytics read starts from', () => {
  // Fails if someone leaves a relation of seriesRuns inlined, so the planner,
  // estimating a handful of candidates, rebuilds it once per candidate run:
  // on prod, an inlined current_series made the context count 316 ms instead
  // of 13 ms. It regressed this way twice.
  it('builds each relation once, whatever the planner estimates', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const pairs = [
        await insertPair(runtime.db, 'codex'),
        await insertPair(runtime.db, 'opencode'),
      ];
      const usage = { input: 1_000n, output: 100n, reasoning: null };
      for (let s = 0; s < 4; s++) {
        const scenario = await insertScenario(
          runtime.db,
          mailer,
          'not_named',
          s % 2 === 0,
        );
        for (const pair of pairs)
          for (let n = 0; n < 5; n++)
            await insertEndedRun(runtime, mailer, {
              pair,
              scenario,
              at: day(2 + n),
              usage,
              judging: [outcome('used_the_product')],
            });
      }

      const explained = await sql<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>`
        explain (analyze, format json)
        with ${seriesRuns(
          {
            ...mailer.scope,
            ...window,
            half: 'preference',
            endings: COUNTED_ENDINGS,
            mcpSetting: 'found',
          },
          'with_interrupted',
        )}
        select count(*) from series_runs where in_current_series`.execute(
        runtime.db,
      );
      const [{ Plan: plan }] = explained.rows[0]!['QUERY PLAN'];

      expect(
        rebuiltJoins(plan).map((node) => ({
          join: node['Node Type'],
          loops: node['Actual Loops'],
          over: (node.Plans ?? []).map((child) => child['CTE Name']),
        })),
      ).toEqual([]);
    });
  });
});
