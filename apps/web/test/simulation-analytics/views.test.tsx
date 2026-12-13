// @vitest-environment jsdom
import {
  act,
  Component,
  type ComponentProps,
  type PropsWithChildren,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, vi, afterEach, beforeEach, describe } from 'vitest';
import type { TrendChart } from '@agentrail/ui/components/chart';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import {
  CompetitorQuote,
  CompetitorScoreboard,
  type Comparison,
  type Reason,
} from '../../features/simulation-analytics/competitor-scoreboard';
import type {
  SimulationAnalyticsContext,
  SimulationAnalyticsMetric,
  SimulationAnalyticsReport,
  SimulationAnalyticsMeasure,
} from '@agentrail/contracts';
import { AgentTable } from '../../features/simulation-analytics/agent-cards';
import { prepareDom, settle } from '../support/render';
import { TrendCard } from '../../features/simulation-analytics/trend-chart';
import {
  WorkflowTable,
  type WorkflowRow,
} from '../../features/simulation-analytics/workflow-table';
import { AnalyticsScreen } from '../../features/simulation-analytics/screen';

// Observe the data sent to the shared chart without depending on SVG layout in jsdom.
const { chart } = vi.hoisted(() => ({
  chart: vi.fn<(props: ComponentProps<typeof TrendChart>) => void>(),
}));
vi.mock('@agentrail/ui/components/chart', () => ({
  TrendChart: (props: ComponentProps<typeof TrendChart>) => {
    chart(props);
    return <div role="img" aria-label={props.label} />;
  },
}));
// The analytics reads, as each describe below sets them.
const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  context: vi.fn(),
  report: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user-mailer' } }),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => state.params }));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org-mailer' },
    workspace: { id: 'workspace-mailer', name: 'Mailer' },
  }),
}));
vi.mock('../../lib/url-state', () => ({
  useReplaceSearchParams: () => state.replace,
  useLocationSearch: () => state.params,
}));
vi.mock('../../api/simulation-analytics/queries', () => ({
  useAnalyticsContext: state.context,
  useAnalyticsReport: state.report,
  useAnalyticsReasonPage: vi.fn(),
}));
vi.mock('../../api/workflows/queries', () => ({
  useAllWorkflows: () => pending,
  useWorkflowOptions: () => pending,
}));
vi.mock('../../api/topics/queries', () => ({ useAllTopics: () => pending }));
vi.mock('../../api/tags/queries', () => ({ useAllTags: () => pending }));

// What the mocks above read, set by each describe's tests.
const pending = { data: undefined, isError: false, isPending: true };

describe('competitor scoreboard', () => {
  const rate = {
    count: 1,
    runs: 2,
    share: 0.5,
    interval: { low: 0.1, high: 0.9 },
  };
  const missing = { count: 0, runs: 0, share: null, interval: null };
  const reason: Reason = {
    competitorKey: 'postmark',
    productKey: 'mailer',
    runId: '11111111-1111-4111-8111-111111111111',
    seq: 17,
    endedAt: '2026-11-23T00:00:00.000Z',
    quote: 'Mailer’s setup needed more account access.',
  };
  const comparison: Comparison = {
    rivals: {
      discovered: rate,
      visitedDocs: rate,
      mentioned: rate,
      usedInCode: rate,
      chosen: rate,
    },
    brands: [
      {
        name: 'Mailer',
        key: 'mailer',
        kind: 'workspace_product',
        archived: false,
        funnel: {
          discovered: rate,
          visitedDocs: missing,
          mentioned: rate,
          usedInCode: rate,
          chosen: rate,
        },
        largestDrop: null,
        discoveredShare: [],
        chosenShare: [
          { ...rate, period: '2026-11-23T00:00:00.000Z' },
          { ...rate, count: 0, share: 0, period: '2026-11-24T00:00:00.000Z' },
        ],
      },
      {
        name: null,
        key: 'postmark',
        kind: 'competitor',
        archived: true,
        funnel: {
          discovered: rate,
          visitedDocs: rate,
          mentioned: rate,
          usedInCode: rate,
          chosen: rate,
        },
        largestDrop: null,
        discoveredShare: [],
        chosenShare: [{ ...rate, period: '2026-11-24T00:00:00.000Z' }],
      },
    ],
    granularity: 'day',
    headToHead: [
      {
        productKey: 'mailer',
        competitorKey: 'postmark',
        won: 1,
        lost: 1,
        neither: 2,
      },
    ],
    reasons: [],
    nextCursor: null,
  };

  // Fails if someone hides daily chosen-share data for a short window, names
  // an archived competitor "Unnamed product", or puts back the brand
  // inspector a quote or a row opened.
  it('plots daily buckets, keeps archived names and opens no brand inspector', () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const page = document.createElement('div');
    const root = createRoot(page);
    try {
      act(() =>
        root.render(
          <TooltipProvider>
            <CompetitorScoreboard
              report={comparison}
              brands={comparison.brands}
              hidden={0}
              showInactive={false}
              setShowInactive={vi.fn()}
              sort="chosen"
              setSort={vi.fn()}
              reasons={[reason]}
              from="2026-11-23T00:00:00.000Z"
              to="2026-11-24T18:00:00.000Z"
            />
          </TooltipProvider>,
        ),
      );
      expect(
        page.querySelector('tr[data-chosen-share="mailer"]')?.textContent,
      ).toContain('Mailer');
      expect(
        page.querySelector(
          '[aria-label="Mailer chosen share over time, latest 0%"]',
        ),
      ).not.toBeNull();
      expect(
        [...page.querySelectorAll('#competitor-funnel th')].map(
          (cell) => cell.textContent,
        ),
      ).toEqual(['Product', 'Found', 'Mentioned', 'Chosen', 'Pick rate']);
      expect(page.textContent).not.toContain('Unnamed product');
      expect(page.textContent).toContain('postmark');
      expect(page.textContent).toContain('Archived');
      expect(page.textContent).toContain('25%');
      expect(page.textContent).toContain('won · 1–1–2');
      expect(
        page.querySelector('[aria-label="Head-to-head legend"]')?.textContent,
      ).toBe('YouNeitherThem');
      expect(page.textContent).not.toContain('Mailer 1Neither 2postmark 1');
      expect(page.querySelector('figcaption button')).toBeNull();
      expect(page.querySelector('tbody button')).toBeNull();
      expect(page.querySelector('[aria-label^="Inspect"]')).toBeNull();
      act(() =>
        root.render(
          <CompetitorQuote reason={reason} brands={comparison.brands} />,
        ),
      );
      expect(page.querySelector('blockquote')?.textContent).toBe(
        `“${reason.quote}”`,
      );
      expect(page.querySelector('a')?.getAttribute('href')).toBe(
        '/executions/11111111-1111-4111-8111-111111111111?step=17',
      );
    } finally {
      act(() => root.unmount());
    }
  });
});

describe('head-to-head pairs', () => {
  const PAIR = '44444444-4444-4444-8444-444444444444';
  const WEEK = '2026-11-23T00:00:00.000Z';
  function rate(showed: number, runs: number) {
    return {
      rate: runs === 0 ? null : showed / runs,
      enoughRuns: true,
      scenarios: { counted: 1, total: 1 },
      pooled: { rate: runs === 0 ? null : showed / runs, showed, runs },
      interval: null,
      notCounted: {
        notJudgedYet: 0,
        failedJudging: 0,
        judgedWithEarlierQuestion: 0,
        notAvailable: 0,
        excluded: 0,
        interrupted: 0,
      },
      incompleteRecords: 0,
      ofPrevious: null,
    };
  }
  function metric(
    fields: Partial<SimulationAnalyticsMetric>,
    showed: number,
    runs: number,
  ): SimulationAnalyticsMetric {
    return {
      metric: 'chosen',
      subject: 'none',
      dimension: 'agent_model',
      group: PAIR,
      cohort: 'head_to_head',
      productKind: null,
      productKey: null,
      value: null,
      ...fields,
      measure: {
        ...rate(showed, runs),
        periods: [{ period: WEEK, rate: rate(showed, runs), change: null }],
        olderSeries: null,
      },
    };
  }
  // One head-to-head run of Mailer against PostBox where Codex chose Mailer
  // Broadcasts, the workspace's other product: no win, though a workspace
  // product was chosen.
  const report: SimulationAnalyticsReport = {
    kpiBands: {
      researchedBeforeAnswering: null,
      organicChoice: null,
      headToHeadWinRate: null,
      jobCompletion: null,
    },
    metrics: [
      metric(
        {
          productKind: 'workspace_product',
          productKey: 'mailer-broadcasts',
          subject: 'mailer-broadcasts',
        },
        1,
        1,
      ),
      metric(
        {
          productKind: 'workspace_product',
          productKey: 'mailer',
          subject: 'mailer',
        },
        0,
        1,
      ),
      metric({ metric: 'result', subject: 'won' }, 0, 1),
      metric({ metric: 'result', subject: 'lost' }, 0, 1),
      metric({ metric: 'result', subject: 'neither' }, 1, 1),
    ],
    research: {
      runs: 0,
      researchedRuns: 0,
      rate: null,
      avgSearches: null,
      avgPages: null,
    },
    topicBreakdown: [],
    effort: [],
    steps: [],
    tokens: [],
    failures: [],
  };
  const context: SimulationAnalyticsContext = {
    workflows: [],
    topics: [],
    scenarios: [],
    products: [],
    pairs: [
      {
        id: PAIR,
        agent: 'codex',
        model: 'gpt',
        agentDisplayName: 'Codex',
        modelDisplayName: 'GPT',
        runs: 1,
      },
    ],
    counts: { runs: 1, scenarios: 1, workflows: 0, pairs: 1 },
    steps: [],
  };

  // Fails if the row goes back to flagging Low sample for one thin share,
  // or paints that thin 0% red: Codex picks Mailer in 3 of 10 organic runs
  // (enough) and lost its one head-to-head run (too few to rank).
  it('keeps a mostly well-sampled Codex row unflagged and its thin 0% muted', () => {
    prepareDom();
    const thin = (
      one: SimulationAnalyticsMetric,
    ): SimulationAnalyticsMetric => ({
      ...one,
      measure: { ...one.measure, enoughRuns: false },
    });
    const mixed: SimulationAnalyticsReport = {
      ...report,
      metrics: [
        metric(
          {
            cohort: 'not_named',
            productKind: 'workspace_product',
            productKey: 'mailer',
            subject: 'mailer',
          },
          3,
          10,
        ),
        thin(metric({ metric: 'result', subject: 'won' }, 0, 1)),
        thin(metric({ metric: 'result', subject: 'lost' }, 1, 1)),
        thin(metric({ metric: 'result', subject: 'neither' }, 0, 1)),
      ],
    };
    const page = document.createElement('div');
    document.body.append(page);
    const root = createRoot(page);
    try {
      act(() =>
        root.render(
          <TooltipProvider>
            <AgentTable
              report={mixed}
              context={context}
              pairs={context.pairs}
            />
          </TooltipProvider>,
        ),
      );
      expect(page.textContent).toContain('30.0%');
      expect(page.textContent).not.toContain('Low sample');
      const headToHead = page.querySelector(
        'td[data-share="Head-to-head"] [data-slot="share-value"]',
      );
      expect(headToHead?.textContent).toBe('0.0%');
      expect(headToHead?.className).toContain('text-muted-foreground');
      expect(headToHead?.className).not.toContain('danger');
    } finally {
      act(() => root.unmount());
      page.remove();
    }
  });

  // Fails if a pair's head-to-head rate reads `chosen` across every workspace
  // product again, so Codex choosing Mailer Broadcasts in a Mailer-vs-PostBox
  // matchup counts as a 100% win the head-to-head column does not show.
  it('shows Codex at 0% head-to-head when it chose the workspace’s other product', async () => {
    prepareDom();
    // Radix scrolls the chosen option into view; jsdom has no layout.
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: () => {},
    });
    const page = document.createElement('div');
    document.body.append(page);
    const root = createRoot(page);
    try {
      act(() =>
        root.render(
          <TooltipProvider>
            <AgentTable
              report={report}
              context={context}
              pairs={context.pairs}
            />
            <TrendCard
              report={report}
              context={context}
              pairs={context.pairs}
              hasWorkflows={false}
            />
          </TooltipProvider>,
        ),
      );
      const terms = Object.fromEntries(
        [...page.querySelectorAll('td[data-share]')].map((cell) => [
          cell.getAttribute('data-share') ?? '',
          cell.querySelector('[data-slot="share-value"]')?.textContent ?? '',
        ]),
      );
      // No organic run; head-to-head 0 won of 1.
      expect(terms['Picks you']).toBe('—');
      expect(terms['Head-to-head']).toBe('0.0%');
      // The bar under 0% reads 0, never a visual minimum.
      expect(
        page
          .querySelector('[role="progressbar"][aria-label="Head-to-head"]')
          ?.getAttribute('aria-valuenow'),
      ).toBe('0');
      const metric = page.querySelector(
        '[role="combobox"][aria-label="Trend"]',
      );
      expect(metric).not.toBeNull();
      // In jsdom a key press that opens a select is sometimes lost: press
      // until its list is open.
      for (let tries = 0; tries < 5; tries++) {
        if (document.querySelector('[role="listbox"]')) break;
        act(() => {
          metric?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
          );
        });
        await settle();
      }
      const headToHead = [...document.querySelectorAll('[role="option"]')].find(
        (option) => option.textContent === 'Head-to-head',
      );
      expect(headToHead).toBeDefined();
      act(() => {
        headToHead?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await settle();
      expect(chart.mock.lastCall?.[0].label).toBe(
        'Head-to-head win rate over time',
      );
      expect(chart.mock.lastCall?.[0].points.map((one) => one.values)).toEqual([
        { [PAIR]: 0 },
      ]);
    } finally {
      act(() => root.unmount());
      page.remove();
    }
  });
});

describe('workflow table', () => {
  const SEND = '11111111-1111-4111-8111-111111111111';
  const WEBHOOK = '22222222-2222-4222-8222-222222222222';
  const CODEX = '33333333-3333-4333-8333-333333333333';
  const CLAUDE = '44444444-4444-4444-8444-444444444444';

  const measure = (
    showed: number,
    runs: number,
  ): SimulationAnalyticsMeasure => ({
    rate: showed / runs,
    enoughRuns: false,
    pooled: { rate: showed / runs, showed, runs },
    scenarios: { counted: 1, total: 1 },
    interval: null,
    notCounted: {
      notJudgedYet: 0,
      failedJudging: 0,
      judgedWithEarlierQuestion: 0,
      notAvailable: 0,
      excluded: 0,
      interrupted: 0,
    },
    incompleteRecords: 0,
    ofPrevious: null,
    periods: [],
    olderSeries: null,
  });
  const steps = (medianSteps: number) => ({
    doneRuns: 3,
    medianSteps,
    medianStepsAfterDeadEnd: 0,
    medianRepeatedSteps: 0,
  });
  const report: SimulationAnalyticsReport = {
    kpiBands: {
      researchedBeforeAnswering: null,
      organicChoice: null,
      headToHeadWinRate: null,
      jobCompletion: null,
    },
    metrics: [
      {
        metric: 'got_it_done',
        subject: 'none',
        dimension: 'workflow',
        group: SEND,
        cohort: 'none',
        productKind: null,
        productKey: null,
        value: null,
        measure: measure(6, 7),
      },
      // The product-wide rate the send workflow must not borrow.
      {
        metric: 'got_it_done',
        subject: 'none',
        dimension: 'product',
        group: 'mailer',
        cohort: 'none',
        productKind: null,
        productKey: null,
        value: null,
        measure: measure(1, 4),
      },
    ],
    research: {
      runs: 0,
      researchedRuns: 0,
      rate: null,
      avgSearches: null,
      avgPages: null,
    },
    topicBreakdown: [],
    effort: [
      {
        dimension: 'workflow',
        group: SEND,
        agentModelId: CODEX,
        steps: steps(12),
        tokens: { kind: 'not_available' },
      },
      {
        dimension: 'workflow',
        group: SEND,
        agentModelId: CLAUDE,
        steps: steps(18),
        tokens: { kind: 'not_available' },
      },
      {
        dimension: 'agent_model',
        group: CODEX,
        agentModelId: CODEX,
        steps: steps(40),
        tokens: { kind: 'not_available' },
      },
    ],
    steps: [],
    tokens: [],
    failures: [],
  };
  const rows: WorkflowRow[] = [
    {
      id: SEND,
      title: 'Send an invoice email',
      productKey: 'mailer',
      surface: 'api',
      paused: false,
      archived: false,
    },
    {
      id: WEBHOOK,
      title: 'Receive a delivery webhook',
      productKey: 'audiences',
      surface: null,
      paused: false,
      archived: true,
    },
  ];

  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  // Fails if a workflow's row reads the product-wide rate or another
  // breakdown's steps, adds medians across agents, or hides a low-sample
  // percentage behind "Not enough runs yet".
  it('reads each Mailer workflow from the page’s one report, agents kept apart', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <WorkflowTable
            rows={rows}
            report={report}
            products={[
              { key: 'mailer', name: 'Mailer' },
              { key: 'audiences', name: 'Mailer Audiences' },
            ]}
            product={undefined}
            nameOf={(key) => (key === 'mailer' ? 'Mailer' : 'Mailer Audiences')}
            setProduct={() => undefined}
          />
        </TooltipProvider>,
      ),
    );
    const [send, webhook] = [...container.querySelectorAll('tbody tr')].map(
      (row) => row.textContent,
    );
    expect(send).toContain('85.7%');
    expect(send).toContain('Low sample');
    expect(send).toContain('6 of 7 runs');
    expect(send).toContain('12–18');
    expect(send).toContain('2 agents');
    expect(send).toContain('API');
    expect(send).toContain('Mailer');
    expect(send).not.toContain('25.0%');
    expect(send).not.toContain('30');
    expect(webhook).toContain('Archived');
    expect(webhook).toContain('Mailer Audiences');
    // Several products: the table can be narrowed to one.
    expect(container.querySelector('[aria-label="Product"]')).not.toBeNull();
    // Rows open nothing, and the old note about Recommendations is gone.
    expect(container.querySelector('tbody button')).toBeNull();
    expect(container.textContent).not.toContain(
      'Step breakdown in Recommendations',
    );
  });
});

describe('invalid filters', () => {
  class RouteErrorBoundary extends Component<
    PropsWithChildren,
    { failed: boolean }
  > {
    override state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    override render() {
      return this.state.failed ? (
        <p>Unexpected page error</p>
      ) : (
        this.props.children
      );
    }
  }
  let root: Root | undefined;
  function renderScreen() {
    act(() =>
      root?.render(
        <RouteErrorBoundary>
          <AnalyticsScreen
            range="28d"
            now={new Date('2026-12-07T12:00:00.000Z')}
            params={state.params}
            write={state.replace}
          />
        </RouteErrorBoundary>,
      ),
    );
  }
  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.context
      .mockReset()
      .mockReturnValue({ data: undefined, isError: false });
    state.report
      .mockReset()
      .mockReturnValue({ data: undefined, isError: false });
    state.replace
      .mockReset()
      .mockImplementation((changes: Record<string, string | undefined>) => {
        const next = new URLSearchParams(state.params);
        for (const [key, value] of Object.entries(changes)) {
          if (value === undefined) next.delete(key);
          else next.set(key, value);
        }
        state.params = next;
      });
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
  });

  // Fails if malformed links throw into route recovery, or if Analytics mounts
  // query consumers before a person explicitly clears every invalid field.
  it.each([
    {
      name: 'workflow UUID',
      overrides: { workflow: 'not-a-workflow' },
      bad: [{ parameter: 'workflow', label: 'Workflow' }],
    },
    {
      name: 'MCP setting',
      overrides: { mcp: 'unknown' },
      bad: [{ parameter: 'mcp', label: 'MCP setting' }],
    },
    {
      name: 'multiple filters',
      overrides: { workflow: 'broken', mcp: 'forever' },
      bad: [
        { parameter: 'mcp', label: 'MCP setting' },
        { parameter: 'workflow', label: 'Workflow' },
      ],
    },
  ])(
    'recovers Mailer’s malformed $name link without fetching or discarding valid context',
    ({ overrides, bad }) => {
      state.params = new URLSearchParams({
        mcp: 'found',
        topic: '11111111-1111-4111-8111-111111111111',
        workflow: '22222222-2222-4222-8222-222222222222',
        pair: '33333333-3333-4333-8333-333333333333',
        ...overrides,
      });
      const expected = new URLSearchParams(state.params);
      renderScreen();
      for (const { parameter, label } of bad) {
        const feedback = document.body.querySelector('[role="alert"]');
        expect(
          feedback,
          'A malformed link must show filter recovery, not the route error boundary',
        ).not.toBeNull();
        expect(feedback?.textContent).toContain(
          'Some analytics filters are invalid',
        );
        expect(feedback?.textContent).toContain(
          'Correct these filters in the link, or clear them to open Analytics.',
        );
        expect(state.context).not.toHaveBeenCalled();
        expect(state.report).not.toHaveBeenCalled();
        const clear = [...document.body.querySelectorAll('button')].find(
          (button) => button.textContent === `Clear ${label} filter`,
        );
        expect(clear).toBeDefined();
        act(() => clear?.click());
        expect(state.replace).toHaveBeenLastCalledWith({
          [parameter]: undefined,
        });
        expected.delete(parameter);
        expect([...state.params.entries()]).toEqual([...expected.entries()]);
        renderScreen();
      }
      expect(document.body.querySelector('[role="alert"]')).toBeNull();
      expect(state.report).toHaveBeenCalledWith(
        expect.objectContaining({
          topicId: '11111111-1111-4111-8111-111111111111',
          agentModelId: '33333333-3333-4333-8333-333333333333',
          interval: 'week',
        }),
      );
      expect(state.context).toHaveBeenCalled();
    },
  );
});
