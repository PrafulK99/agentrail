// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import type { AgentToolSummary } from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { AgentToolsScreen } from '../../features/agent-tools/screen';
import { prepareDom } from '../support/render';

const reads = vi.hoisted(
  (): {
    summary: Mock;
    role: 'admin' | 'member';
    hasNextPage: boolean;
    tools: string[] | null;
  } => ({
    summary: vi.fn(),
    role: 'admin',
    hasNextPage: false,
    tools: null,
  }),
);
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org-northwind' },
    workspace: { id: 'workspace-northwind', name: 'Northwind' },
    role: reads.role,
  }),
}));
vi.mock('@agentrail/ui/components/stacked-column-chart', () => ({
  StackedColumnChart: ({ label }: { label: string }) => (
    <div role="img" aria-label={label} />
  ),
}));
vi.mock('../../api/agent-tools/queries', () => ({
  useAgentToolSummary: reads.summary,
  useAgentToolUsage: () => ({
    isError: false,
    data: {
      window: {
        from: '2026-11-09T00:00:00.000Z',
        to: '2026-12-07T00:00:00.000Z',
      },
      bucket: '1d',
      points: [
        {
          start: '2026-12-01T00:00:00.000Z',
          method: 'tools/call',
          calls: 40,
          errors: 4,
        },
      ],
    },
  }),
  useAgentTools: () => ({
    isError: false,
    hasNextPage: reads.hasNextPage,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    data: {
      pages: [
        {
          window: {
            from: '2026-11-09T00:00:00.000Z',
            to: '2026-12-07T00:00:00.000Z',
          },
          nextCursor: null,
          items:
            reads.tools === null
              ? [tool('search_tickets', false), tool('close_ticket', true)]
              : // tool_01 fails most often, tool_32 least.
                reads.tools.map((name) => ({
                  ...tool(name, false),
                  errorRate: 1 / (Number(name.slice(-2)) + 1),
                })),
        },
      ],
    },
  }),
}));

function tool(name: string, alwaysFails: boolean) {
  return {
    name,
    method: 'tools/call',
    calls: 20,
    errorRate: alwaysFails ? 1 : 0.1,
    toolErrorRate: 0,
    p50Ms: 40,
    p95Ms: 120,
    p99Ms: 400,
    alwaysFails,
    averageResultBytes: 2048,
    p95ResultBytes: 4096,
    averageEstimatedTokens: 512,
  };
}
const totals = (calls: number) => ({
  calls,
  errorRate: calls === 0 ? null : 0.1,
  toolErrorRate: null,
  p50Ms: null,
  p95Ms: calls === 0 ? null : 120,
  p99Ms: null,
  activeClients: calls === 0 ? 0 : 3,
  estimatedOutputTokens: null,
});
// Northwind's MCP server over 3 months: 20 journeys, 4 listed its tools
// and 15 called one; 2 requests used GET and 3 were asked to sign in.
const summary: AgentToolSummary = {
  window: { from: '2026-09-08T00:00:00.000Z', to: '2026-12-07T00:00:00.000Z' },
  current: totals(40),
  previous: totals(20),
  journeys: {
    total: 20,
    listedTools: 4,
    calledTool: 15,
    discoverBand: 'losing_here',
    callBand: 'steady',
  },
  surfaceCounts: { mcp: 40, webmcp: 0, cli: 0, api: 0 },
  unsupportedTransport: 2,
  authChallenges: 3,
};
const quiet: AgentToolSummary = {
  ...summary,
  current: totals(0),
  previous: totals(0),
  journeys: {
    total: 0,
    listedTools: 0,
    calledTool: 0,
    discoverBand: null,
    callBand: null,
  },
  surfaceCounts: { mcp: 0, webmcp: 0, cli: 0, api: 0 },
  unsupportedTransport: 0,
  authChallenges: 0,
};

describe('the Real traffic tab', () => {
  let root: Root;
  let page: HTMLDivElement;
  beforeEach(() => {
    prepareDom();
    reads.role = 'admin';
    reads.hasNextPage = false;
    reads.tools = null;
    reads.summary
      .mockReset()
      .mockReturnValue({ data: summary, isError: false });
    page = document.createElement('div');
    document.body.append(page);
    root = createRoot(page);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });
  function render() {
    act(() =>
      root.render(
        <TooltipProvider>
          <AgentToolsScreen
            range="90d"
            params={new URLSearchParams()}
            write={vi.fn()}
          />
        </TooltipProvider>,
      ),
    );
  }
  const stages = () =>
    [...page.querySelectorAll('[aria-labelledby="journey-stages"] li')].map(
      (stage) => stage.textContent,
    );

  // Fails if the slider's range stops reaching the summary read, a stage
  // stops dividing by every journey, a band chip moves to the wrong stage or
  // Connect gets one, or the notice line drops a count.
  it('shows Northwind’s journeys through Connect, Discover and Call with the API’s bands', () => {
    render();
    expect(reads.summary).toHaveBeenCalledWith(
      expect.objectContaining({ period: '90d', surface: 'mcp' }),
    );
    expect(stages()).toEqual([
      'Connect20Started a session',
      'Discover4Losing here20% of journeys',
      'Call15Steady75% of journeys',
    ]);
    expect(page.textContent).toContain(
      '2 requests used an unsupported transport · 3 were asked to sign in',
    );
    // Subtle divider between scanners switch and transport selector; no inline
    // info-icon clutter on the notice line, journey strip, or KPI strip.
    expect(page.querySelector('[data-slot="notice-divider"]')).not.toBeNull();
    expect(
      page.querySelector('[aria-labelledby="journey-stages"] button'),
    ).toBeNull();
    expect(
      page.querySelector('[aria-label="Real traffic numbers"] button'),
    ).toBeNull();
  });

  // Fails if a tool every counted request failed loses its tag, or the
  // removed lists and diagnostics columns come back.
  it('tags the tool that always fails and leaves out clients, recent calls and diagnostics', () => {
    render();
    const rows = [...page.querySelectorAll('tbody tr')].map(
      (row) => row.textContent,
    );
    expect(rows.find((row) => row.includes('close_ticket'))).toContain(
      'Always fails',
    );
    expect(rows.find((row) => row.includes('search_tickets'))).not.toContain(
      'Always fails',
    );
    expect(
      [...page.querySelectorAll('th')].map((cell) => cell.textContent),
    ).toEqual([
      'Tool or protocol method',
      'Requests',
      'Request errors',
      'Tool errors',
      'p95',
      'Avg size',
    ]);
    for (const removed of [
      'Clients',
      'Recent calls',
      'Advanced diagnostics',
      'Payload',
      'p50',
      'p99',
    ])
      expect(page.textContent).not.toContain(removed);
  });

  // Fails if an empty tab hides the stages instead of dashing them, offers a
  // member the Admin's button, or sends an Admin anywhere but Sources.
  it.each([
    ['admin', '/organization/sources', null],
    ['member', null, 'Only admins can add sources.'],
  ] as const)(
    'shows an empty Real traffic tab to a Northwind %s',
    (role, href, line) => {
      reads.role = role;
      reads.summary.mockReturnValue({ data: quiet, isError: false });
      render();
      expect(stages()).toEqual([
        'Connect—No data',
        'Discover—No data',
        'Call—No data',
      ]);
      expect(page.textContent).toContain('No real traffic yet');
      const add = [...page.querySelectorAll('a')].find(
        (link) => link.textContent === 'Add a source',
      );
      expect(add?.getAttribute('href') ?? null).toBe(href);
      if (line) expect(page.textContent).toContain(line);
      else expect(page.textContent).not.toContain('Only admins');
    },
  );

  const toolNames = () =>
    [...page.querySelectorAll('tbody tr')].map(
      (row) => row.querySelector('td')?.textContent,
    );

  // Fails if a fully loaded tools table goes back to busiest first, or the
  // failure hero stops naming those methods or scales their bar against failures.
  it('puts Northwind’s failing tool first and tells how many requests failed', () => {
    render();
    expect(toolNames()).toEqual(['close_ticketAlways fails', 'search_tickets']);
    expect(page.textContent).toContain(
      'Sorted by error rate, so what to fix is at the top',
    );
    expect(page.querySelector('h2:not(.sr-only)')?.textContent).toBe(
      '1 in 10 agent requests to your MCP server failed in this period.',
    );
    expect(page.textContent).toContain(
      'Most failures come from close_ticket and search_tickets. That’s 4 of 40 requests.',
    );
    const methods = [...page.querySelectorAll('dt')].find(
      (label) => label.textContent === 'From 2 methods',
    );
    expect(
      methods?.parentElement
        ?.querySelector('[data-slot="progress"]')
        ?.getAttribute('aria-valuenow'),
    ).toBe('10');
  });

  // Fails if the hero moves below the journey stages or a percentage loses "of".
  it('leads Northwind’s journey stages with the percentage failure headline', () => {
    reads.summary.mockReturnValue({
      data: { ...summary, current: { ...summary.current, errorRate: 1 } },
      isError: false,
    });
    render();
    const headline =
      '100% of agent requests to your MCP server failed in this period.';
    expect(page.querySelector('h2:not(.sr-only)')?.textContent).toBe(headline);
    expect(page.textContent.indexOf(headline)).toBeLessThan(
      page.textContent.indexOf('Connect20'),
    );
  });

  // Fails if the table sorts a partial page by error rate as if it held
  // every tool, when a failing quiet tool could still be on a later page.
  it('keeps the API’s busiest-first order while more of Northwind’s tools remain', () => {
    reads.hasNextPage = true;
    render();
    expect(toolNames()).toEqual(['search_tickets', 'close_ticketAlways fails']);
    expect(page.textContent).toContain('Busiest first');
    expect(page.textContent).not.toContain('Sorted by error rate');
  });

  // Fails if the tools table shows every row at once, Load more stops adding
  // 15 rows a click, the rows it reveals stop following the error-rate sort,
  // or the button stays once every row is shown.
  it('shows 15 of Northwind’s 32 tools and loads 15 more a click in the same order', () => {
    const names = Array.from(
      { length: 32 },
      (_, index) => `tool_${String(index + 1).padStart(2, '0')}`,
    );
    // The API lists them least failing first; the table sorts worst first.
    reads.tools = names.toReversed();
    render();
    const loadMore = () =>
      [...page.querySelectorAll('button')].find(
        (button) => button.textContent === 'Load more',
      );
    expect(toolNames()).toEqual(names.slice(0, 15));
    act(() => loadMore()?.click());
    expect(toolNames()).toEqual(names.slice(0, 30));
    act(() => loadMore()?.click());
    expect(toolNames()).toEqual(names);
    expect(loadMore()).toBeUndefined();
  });
});
