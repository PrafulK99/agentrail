import { expect, it } from 'vitest';
import type { ReadinessCheckStatus } from '@agentrail/readiness-contracts';

import { catalogById, scoreOutcomes, summaryFacts } from '../../src/index.js';

/** A scored result's layers and checks, from each check's status and earned points. */
function scored(
  outcomes: readonly [
    id: string,
    status: ReadinessCheckStatus,
    earned: number,
  ][],
) {
  const checks = outcomes.map(([id, status, earned]) => {
    const entry = catalogById.get(id);
    if (!entry) throw new Error(`the catalogue has no ${id}`);
    return { entry, status, earned, reasonCode: 'test.outcome' };
  });
  const scoring = scoreOutcomes(checks);
  return {
    layers: scoring.layers,
    checks: checks.map(({ entry, status, earned }) => ({
      id: entry.id,
      version: entry.version,
      status,
      earned,
      points: entry.points,
      reasonCode: 'test.outcome',
      details: {},
      fixGain: scoring.fixGains.get(entry.id) ?? null,
      findings: [],
    })),
  };
}

// Fails if someone lets a layer with only bonus points be the strongest
// (Access here is 1 of 1 from one bonus check, so it would always win),
// takes passed checks from another layer, orders the misses by anything but
// "+N if fixed", or names a strongest layer for a site that earned nothing.
it.each([
  {
    site: 'a layer with only bonus points beside ones that earned some',
    // Catalogue 1.42.0: no payment check is a bonus any more, so the
    // bonus-only layer is Access (markdown-negotiation-vary, 1 of 1).
    outcomes: [
      ['robots-ai-policy-quality', 'passed', 1],
      ['brand-search-accuracy', 'passed', 3],
      ['mcp-registry-listed', 'failed', 0],
      ['wikipedia-presence', 'passed', 4],
      ['markdown-negotiation-vary', 'passed', 1],
      ['public-api', 'passed', 8],
      ['webmcp', 'failed', 0],
    ],
    facts: {
      strongestArea: 'Discovery (being found by agents)',
      strongestPassedChecks: [
        'Wikipedia / Wikidata entity presence',
        'Brand name discoverability',
      ],
      biggestMissedChecks: ['WebMCP support', 'Listed in MCP registries'],
    },
  },
  {
    site: 'only failed checks that are not bonus checks',
    outcomes: [
      ['robots-ai-policy-quality', 'failed', 0],
      ['developer-portal', 'failed', 0],
      ['webmcp', 'failed', 0],
    ],
    facts: null,
  },
] satisfies {
  site: string;
  outcomes: [string, ReadinessCheckStatus, number][];
  facts: ReturnType<typeof summaryFacts>;
}[])('gives the summary facts for $site', ({ outcomes, facts }) => {
  expect(summaryFacts(scored(outcomes))).toEqual(facts);
});
