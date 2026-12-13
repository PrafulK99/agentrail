import { describe, expect, it } from 'vitest';
import type { AgentToolSummary, AgentToolUsage } from '@agentrail/contracts';
import {
  bytes,
  compactCount,
  failureShare,
  failureStory,
  headline,
  sharePercent,
  journeyTakeaway,
  usageChart,
  tableView,
  toolOrder,
  totalCalls,
} from './format';

const totals = (
  overrides: Partial<AgentToolSummary['current']> = {},
): AgentToolSummary['current'] => ({
  calls: 200,
  errorRate: 0.05,
  toolErrorRate: 0.2,
  p50Ms: 40,
  p95Ms: 300,
  p99Ms: 900,
  activeClients: 4,
  estimatedOutputTokens: 12_000,
  ...overrides,
});

describe('headline', () => {
  // Fails if someone folds tool-reported failures into the error rate, or
  // shows one rate in both cards: a tool that said "not found" is not a
  // broken server.
  it('shows the tool error rate apart from the error rate', () => {
    const measures = headline({
      window: {
        from: '2026-11-05T10:00:00.000Z',
        to: '2026-11-12T10:00:00.000Z',
      },
      current: totals(),
      journeys: {
        total: 0,
        listedTools: 0,
        calledTool: 0,
        discoverBand: null,
        callBand: null,
      },
      surfaceCounts: { mcp: 0, webmcp: 0, cli: 0, api: 0 },
      previous: totals({ errorRate: 0.1, toolErrorRate: 0.1 }),
      unsupportedTransport: 0,
      authChallenges: 0,
    });
    const byKey = Object.fromEntries(measures.map((one) => [one.key, one]));
    expect(byKey.errorRate?.value).toBe('5.0%');
    expect(byKey.toolErrorRate?.value).toBe('20.0%');
    // Fewer errors is good news; more tool errors is not.
    expect(byKey.errorRate?.change).toEqual({
      text: '-5.0 pts',
      tone: 'positive',
    });
    expect(byKey.toolErrorRate?.change).toEqual({
      text: '+10.0 pts',
      tone: 'negative',
    });
  });
});

describe('usageChart', () => {
  // Fails if the chart draws only the buckets the API returned: a quiet day
  // would vanish from the axis and two busy days would sit side by side.
  it('keeps a bucket without calls on the axis, as zero', () => {
    const usage: AgentToolUsage = {
      window: {
        from: '2026-11-09T10:00:00.000Z',
        to: '2026-11-12T10:00:00.000Z',
      },
      bucket: '1d',
      points: [
        {
          start: '2026-11-09T00:00:00.000Z',
          method: 'tools/call',
          calls: 4,
          errors: 0,
        },
        {
          start: '2026-11-11T00:00:00.000Z',
          method: 'tools/call',
          calls: 2,
          errors: 1,
        },
      ],
    };
    const chart = usageChart(usage);
    expect(chart.points.map((point) => point.values['tools/call'])).toEqual([
      4, 0, 2, 0,
    ]);
  });
});

describe('bytes', () => {
  // Fails if sizes are shown as raw byte counts or in the wrong unit.
  it('reads sizes in the unit that fits', () => {
    expect(bytes(820)).toBe('820 B');
    expect(bytes(4200)).toBe('4.2 kB');
    expect(bytes(1_300_000)).toBe('1.3 MB');
  });
});

describe('a paged table', () => {
  // Fails if someone lets a failed next page replace the rows already
  // loaded: a member would lose what they were reading to an error.
  it('keeps loaded rows when a later page fails, and shows the error alone only when nothing loaded', () => {
    expect(tableView(true, [{ name: 'find_order' }])).toBe('rows');
    expect(tableView(true, undefined)).toBe('nothing');
    expect(tableView(false, undefined)).toBe('loading');
    expect(tableView(false, [])).toBe('empty');
  });
});

describe('surface counts', () => {
  // Fails if a tab writes 53875 in full again, or a quiet surface loses its 0.
  it('writes counts compactly and adds every surface up', () => {
    expect(compactCount(53_875)).toBe('53.9k');
    expect(compactCount(940)).toBe('940');
    expect(compactCount(0)).toBe('0');
    expect(compactCount(1_250_000)).toBe('1.3M');
    expect(totalCalls({ mcp: 53_875, webmcp: 12, cli: 3, api: 10 })).toBe(
      53_900,
    );
  });
});

type ToolRow = Parameters<typeof toolOrder>[0][number];
const toolRow = (
  name: string | null,
  method: string,
  calls: number,
  errorRate: number | null,
): ToolRow => ({
  name,
  method,
  calls,
  errorRate,
  toolErrorRate: 0,
  p50Ms: 10,
  p95Ms: 20,
  p99Ms: 30,
  alwaysFails: errorRate === 1,
  averageResultBytes: 100,
  p95ResultBytes: 200,
  averageEstimatedTokens: 25,
});

// Northwind's MCP server, busiest first as the API pages it: 86 requests,
// 29 failed; prompts/list and GET fail every time.
const tools = [
  toolRow('initialize', 'initialize', 21, 0.286),
  toolRow(null, 'tools/list', 19, 0),
  toolRow('prompts/list', 'prompts/list', 13, 1),
  toolRow(null, 'GET', 10, 1),
  toolRow('workspaces_list', 'tools/call', 1, null),
];
const names = (rows: readonly ToolRow[]) =>
  rows.map((row) => row.name ?? row.method);

describe('toolOrder', () => {
  // Fails if a fully loaded table goes back to busiest first, a tool with
  // no counted request jumps above a working one, or ties stop falling
  // back to calls.
  it('puts Northwind’s always-failing tools first when every tool is loaded', () => {
    const ordered = toolOrder(tools, false);
    expect(ordered.order).toBe('errorRate');
    expect(names(ordered.rows)).toEqual([
      'prompts/list',
      'GET',
      'initialize',
      'tools/list',
      'workspaces_list',
    ]);
  });

  // Fails if the order reads request errors only: search_tickets answers
  // every call with a tool error, so it is what to fix first, not last.
  it('ranks a tool whose every call returns a tool error with the failing ones', () => {
    const toolErrors = {
      ...toolRow('search_tickets', 'tools/call', 5, 0),
      toolErrorRate: 1,
    };
    // 40% request and 50% tool errors is a 50% tool, below a 60% one: adding
    // the two rates would put it first.
    const both = {
      ...toolRow('create_ticket', 'tools/call', 4, 0.4),
      toolErrorRate: 0.5,
    };
    const sixty = toolRow('update_ticket', 'tools/call', 4, 0.6);
    expect(names(toolOrder([both, sixty], false).rows)).toEqual([
      'update_ticket',
      'create_ticket',
    ]);
    const ordered = toolOrder([...tools, toolErrors], false);
    expect(names(ordered.rows).slice(0, 3)).toEqual([
      'prompts/list',
      'GET',
      'search_tickets',
    ]);
  });

  // Fails if a partial first page is sorted by error rate as if it held
  // every tool: a 100% failing quiet tool may still be on page two.
  it('keeps the API’s busiest-first order while more pages remain', () => {
    const ordered = toolOrder(tools, true);
    expect(ordered.order).toBe('busiest');
    expect(names(ordered.rows)).toEqual(names(tools));
  });
});

describe('failureStory', () => {
  // Fails if the failed count stops reading the period's own rate, the
  // methods stop being ranked by their failed requests, or the rate after
  // the fix keeps their failures in.
  it('names the methods behind Northwind’s failures and the rate without them', () => {
    const story = failureStory(
      { current: totals({ calls: 86, errorRate: 29 / 86 }) },
      tools,
    );
    expect(story).toEqual({
      calls: 86,
      failed: 29,
      rate: 29 / 86,
      kind: 'always',
      top: ['prompts/list', 'GET'],
      fromTop: 23,
      afterFix: 6 / 86,
    });
    expect(failureShare(29 / 86)).toEqual({ kind: 'ratio', value: '1 in 3' });
    expect(failureShare(0.62)).toEqual({ kind: 'percent', value: '62%' });
  });

  // Fails if a method that always fails outranks one with far more failed
  // requests just for always failing, or the story says "every time" of a
  // method that does not.
  it('ranks a 500-failure method above a 1-failure method that always fails', () => {
    const story = failureStory(
      { current: totals({ calls: 2001, errorRate: 501 / 2001 }) },
      [
        toolRow('search_tickets', 'tools/call', 2000, 0.25),
        toolRow('close_ticket', 'tools/call', 1, 1),
      ],
    );
    expect(story?.top).toEqual(['search_tickets', 'close_ticket']);
    expect(story?.fromTop).toBe(501);
    expect(story?.kind).toBe('most');
  });

  // Fails if the hero shows for a period nothing failed in.
  it('has nothing to say when no request failed', () => {
    expect(
      failureStory({ current: totals({ calls: 86, errorRate: 0 }) }, tools),
    ).toBeNull();
  });
});

describe('journeyTakeaway', () => {
  // Figma's Northwind week: 127 journeys connect, 55 list the tools (43%,
  // half_drop) and 4 call one (3%, losing_here).
  const journeys = {
    total: 127,
    listedTools: 55,
    calledTool: 4,
    discoverBand: 'half_drop',
    callBand: 'losing_here',
  } as const;

  // Fails if the line blames Discover for the steeper drop at Call, or
  // measures Call against every journey instead of those that listed.
  it('names the steeper drop at Call for Northwind’s 127 → 55 → 4', () => {
    expect(journeyTakeaway(journeys)).toEqual({
      lead: 'Agents connect and 55 of 127 journeys list your tools',
      emphasis: 'but only 4 of the 55 that listed them went on to call one.',
    });
  });

  // Fails if more calls than listings reads as a drop at Call, or the line
  // speaks while no stage is losing journeys.
  it('claims no drop at Call when more journeys called than listed', () => {
    expect(
      journeyTakeaway({
        total: 100,
        listedTools: 10,
        calledTool: 20,
        discoverBand: 'losing_here',
        callBand: 'losing_here',
      }),
    ).toEqual({
      lead: 'Agents connect',
      emphasis: 'but only 10 of 100 journeys listed your tools.',
    });
    expect(
      journeyTakeaway({
        ...journeys,
        listedTools: 120,
        calledTool: 100,
        discoverBand: 'steady',
        callBand: 'steady',
      }),
    ).toBeNull();
  });
});

describe('sharePercent', () => {
  // Fails if a share above nothing rounds to "0%" again: 56 of 18,960
  // journeys called a tool, which read as "0% of journeys".
  it('keeps one decimal under 1% and whole percent above it', () => {
    expect(sharePercent(56 / 18_960)).toBe('0.3%');
    expect(sharePercent(1 / 2_001)).toBe('<0.1%');
    expect(sharePercent(0)).toBe('0%');
    expect(sharePercent(0.75)).toBe('75%');
  });
});
