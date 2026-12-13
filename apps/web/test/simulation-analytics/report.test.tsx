// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  afterEach,
  expect,
  it,
  vi,
  beforeEach,
  describe,
  type Mock,
} from 'vitest';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import type {
  SimulationAnalyticsContext,
  SimulationAnalyticsMetric,
  SimulationAnalyticsReport,
} from '@agentrail/contracts';
import { AnalyticsScreen } from '../../features/simulation-analytics/screen';
import type { Comparison } from '../../features/simulation-analytics/competitor-scoreboard';
import { CompetitorScreen } from '../../features/simulation-analytics/competitor-screen';
import { useAnalyticsContext } from '../../api/simulation-analytics/queries';
import type { AnalyticsRange } from '../../features/simulation-analytics/filters';

// The moment every view below is drawn at, so each range has one window.
const NOW = new Date('2026-12-07T12:00:00.000Z');
function Simulations({ range = '28d' }: { range?: AnalyticsRange }) {
  return (
    <AnalyticsScreen
      range={range}
      now={NOW}
      params={state.params}
      write={state.replace}
    />
  );
}

// One analytics backend for every describe below: each resets it and sets
// the address, workspace and products it reads in its beforeEach.
type ReportState = {
  params: URLSearchParams;
  replace: Mock;
  context: Mock;
  report: Mock;
  comparison: Mock;
  readContext: (...args: unknown[]) => unknown;
  scope: () => unknown;
  workspace: { id: string; name: string; normalizedDomain?: string };
  products: { key: string; name: string }[];
};
const state = vi.hoisted((): ReportState => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  context: vi.fn(),
  report: vi.fn(),
  comparison: vi.fn(),
  readContext: (...args) => args,
  scope: () => undefined,
  workspace: { id: 'workspace-mailer', name: 'Mailer' },
  products: [],
}));
const refresh = vi.hoisted(() => ({
  workspaceId: 'mailer',
  from: '2026-11-01T00:00:00.000Z',
  read: vi.fn(),
}));
const loadedEmpty = vi.hoisted(() => ({
  data: [],
  isPending: false,
  isError: false,
}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => state.params }));
vi.mock('../../lib/url-state', () => ({
  useReplaceSearchParams: () => state.replace,
  useLocationSearch: () => state.params,
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org-mailer' },
    workspace: state.workspace,
  }),
}));
vi.mock('../../api/workspace-scope', () => ({
  useWorkspaceScope: () => state.scope(),
}));
vi.mock('../../api/topics/queries', () => ({
  useAllTopics: () => loadedEmpty,
}));
vi.mock('../../api/tags/queries', () => ({ useAllTags: () => loadedEmpty }));
vi.mock('../../api/workflows/queries', () => ({
  useAllWorkflows: () => loadedEmpty,
  useWorkflowOptions: () => ({
    data: {
      products: state.products,
      preparationOperations: [],
      facts: [],
      brandVaultVersionId: null,
    },
    isPending: false,
    isError: false,
  }),
}));
vi.mock('../../api/simulation-analytics/requests', () => ({
  readAnalyticsContext: (...args: unknown[]): unknown =>
    state.readContext(...args),
  readAnalyticsReport: (...args: unknown[]): unknown => state.report(...args),
  readCompetitorComparison: (...args: unknown[]): unknown =>
    state.comparison(...args),
}));

describe('report context race', () => {
  beforeEach(() => {
    state.context.mockReset();
    state.report.mockReset();
    state.comparison.mockReset();
    state.replace.mockReset();
    state.readContext = (...args) => state.context(...args);
    state.scope = () => ({
      api: vi.fn(),
      scope: {
        userId: 'user-mailer',
        orgId: 'org-mailer',
        workspaceId: 'workspace-mailer',
      },
      enabled: true,
    });
    state.params = new URLSearchParams();
    state.workspace = { id: 'workspace-mailer', name: 'Mailer' };
    state.products = [];
  });
  const metric: SimulationAnalyticsMetric = {
    metric: 'got_it_done',
    subject: 'none',
    dimension: 'total',
    group: 'none',
    cohort: 'none',
    productKind: null,
    productKey: null,
    value: null,
    measure: {
      rate: 1,
      enoughRuns: false,
      scenarios: { counted: 1, total: 1 },
      pooled: { rate: 1, showed: 1, runs: 1 },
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
    },
  };
  const report: SimulationAnalyticsReport = {
    kpiBands: {
      researchedBeforeAnswering: null,
      organicChoice: null,
      headToHeadWinRate: null,
      jobCompletion: null,
    },
    metrics: [
      metric,
      { ...metric, dimension: 'agent_model', group: 'pair-codex' },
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
  const codex = {
    id: 'pair-codex',
    agent: 'codex',
    model: 'gpt',
    agentDisplayName: 'Codex',
    modelDisplayName: 'Old GPT',
    runs: 7,
  };
  const context: SimulationAnalyticsContext = {
    workflows: [],
    topics: [],
    scenarios: [],
    products: [],
    pairs: [codex],
    counts: { runs: 7, scenarios: 1, workflows: 1, pairs: 1 },
    steps: [],
  };
  let root: Root;
  let container: HTMLDivElement;
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  // Fails if a new filter's report renders using the previous filter's counts
  // or frozen step titles while the current context request is still pending.
  it('keeps Mailer filters focused but waits for matching context before rendering a faster report', async () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    let finishContext: (value: SimulationAnalyticsContext) => void = () => {
      throw new Error('Context request has not started');
    };
    state.context.mockResolvedValueOnce(context).mockImplementation(
      () =>
        new Promise<SimulationAnalyticsContext>((resolve) => {
          finishContext = resolve;
        }),
    );
    state.report.mockResolvedValue(report);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    let range: AnalyticsRange = '28d';
    const draw = () =>
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <Simulations range={range} />
          </TooltipProvider>
        </QueryClientProvider>,
      );
    const flush = async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };
    act(draw);
    await flush();
    await flush();
    // The pair is named beside its marks, so the agent and model are the words
    // on the page. This fails if the report paints before its context has arrived.
    expect(container.textContent).toContain('Codex');
    expect(container.textContent).toContain('Old GPT');
    range = '7d';
    act(draw);
    await flush();
    expect(state.report).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain('Old GPT');
    expect(container.textContent).toContain('Loading Analytics');
    act(() => {
      finishContext({
        ...context,
        pairs: [{ ...codex, modelDisplayName: 'New GPT' }],
      });
    });
    await flush();
    expect(container.textContent).toContain('Codex');
    expect(container.textContent).toContain('New GPT');
    expect(container.textContent).not.toContain('Old GPT');
    client.clear();
  });
  // Fails if the report is asked only once the context has arrived again: on
  // prod that put the report's 1.2 s after the context's 0.5 s on every load.
  it('asks for Mailer’s report while its context is still on the way', async () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.context.mockImplementation(
      () => new Promise<SimulationAnalyticsContext>(() => undefined),
    );
    state.report.mockResolvedValue(report);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <Simulations />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(state.context).toHaveBeenCalledTimes(1);
    expect(state.report).toHaveBeenCalledTimes(1);
    client.clear();
  });
});

describe('choice without completion', () => {
  beforeEach(() => {
    state.context.mockReset();
    state.report.mockReset();
    state.comparison.mockReset();
    state.replace.mockReset();
    state.readContext = (...args) => state.context(...args);
    state.scope = () => ({
      api: vi.fn(),
      scope: {
        userId: 'user-mailer',
        orgId: 'org-mailer',
        workspaceId: 'workspace-mailer',
      },
      enabled: true,
    });
    state.params = new URLSearchParams();
    state.workspace = {
      id: 'workspace-mailer',
      name: 'Mailer (Prod Data)',
      normalizedDomain: 'mailer.example.com',
    };
    state.products = [{ key: 'mailer', name: 'Mailer' }];
  });
  function rate(showed: number, runs: number) {
    return {
      rate: runs === 0 ? null : showed / runs,
      enoughRuns: false,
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
      metric: 'got_it_done',
      subject: 'none',
      dimension: 'total',
      group: 'none',
      cohort: 'none',
      productKind: null,
      productKey: null,
      value: null,
      ...fields,
      measure: {
        ...rate(showed, runs),
        periods: [
          {
            period: '2026-11-02T00:00:00.000Z',
            rate: rate(showed, runs),
            change: null,
          },
        ],
        olderSeries: null,
      },
    };
  }
  const organic = {
    cohort: 'not_named',
    productKind: 'workspace_product',
    productKey: 'mailer',
    subject: 'mailer',
  } as const;
  // Six Mailer runs judged; none reached the job, two chose Mailer and four
  // chose PostBox.
  const report: SimulationAnalyticsReport = {
    kpiBands: {
      researchedBeforeAnswering: null,
      organicChoice: null,
      headToHeadWinRate: null,
      jobCompletion: null,
    },
    metrics: [
      metric({}, 0, 0),
      metric({ metric: 'reach' }, 0, 6),
      metric({ ...organic, metric: 'choice' }, 2, 6),
      metric(
        {
          ...organic,
          metric: 'choice',
          subject: 'postbox',
          productKind: 'competitor',
          productKey: 'postbox',
        },
        4,
        6,
      ),
      metric(
        {
          ...organic,
          metric: 'chosen',
          dimension: 'agent_model',
          group: 'pair-codex',
        },
        2,
        6,
      ),
    ],
    research: {
      runs: 6,
      researchedRuns: 3,
      rate: 0.5,
      avgSearches: 1.5,
      avgPages: 2,
    },
    topicBreakdown: [
      {
        topicId: '11111111-1111-4111-8111-111111111111',
        topicName: 'Transactional email',
        runs: 6,
        chosen: 2,
        mentioned: 4,
        rate: 2 / 6,
      },
    ],
    effort: [],
    steps: [],
    tokens: [],
    failures: [],
  };
  const context: SimulationAnalyticsContext = {
    workflows: [],
    topics: [],
    scenarios: [],
    products: [
      {
        kind: 'workspace_product',
        key: 'mailer',
        name: 'Mailer',
        archived: false,
      },
      { kind: 'competitor', key: 'postbox', name: 'PostBox', archived: true },
    ],
    pairs: [
      {
        id: 'pair-codex',
        agent: 'codex',
        model: 'gpt',
        agentDisplayName: 'Codex',
        modelDisplayName: 'GPT',
        runs: 6,
      },
    ],
    counts: { runs: 6, scenarios: 1, workflows: 1, pairs: 1 },
    steps: [],
  };
  let root: Root;
  let container: HTMLDivElement;
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  // Fails if someone puts back the gate that hides every section behind a
  // "Job outcomes are not available yet" empty state when no Mailer run
  // reached the job, or shows job tables to a workspace with no workflows.
  it('shows who wins and topics for Mailer when choices were judged but no run reached the job', async () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.context.mockResolvedValue(context);
    state.report.mockResolvedValue(report);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <Simulations />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    for (let flush = 0; flush < 2; flush += 1)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const text = container.textContent;
    expect(text).not.toContain('Job outcomes are not available yet');
    expect(text).toContain('Who wins');
    // Job completion has no workflow to measure: a dash, and why.
    expect(text).toContain('No workflows yet');
    // The topic table replaces the workflow table.
    expect(text).toContain('By topic');
    expect(text).toContain('Transactional email');
    expect(text).not.toContain('Workflows');
    // An archived competitor keeps its real name without an Archived pill.
    expect(text).toContain('PostBox');
    expect(text).not.toContain('Archived');
    // The workspace's own product name, never the workspace's label.
    expect(text).not.toContain('Prod Data');
    client.clear();
  });
});

describe('product filter by topic', () => {
  function rate(showed: number, runs: number) {
    return {
      rate: runs === 0 ? null : showed / runs,
      enoughRuns: false,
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
      metric: 'got_it_done',
      subject: 'none',
      dimension: 'total',
      group: 'none',
      cohort: 'none',
      productKind: null,
      productKey: null,
      value: null,
      ...fields,
      measure: { ...rate(showed, runs), periods: [], olderSeries: null },
    };
  }
  const ARCHIVED = '22222222-2222-4222-8222-222222222222';
  const organic = {
    cohort: 'not_named',
    productKind: 'workspace_product',
    productKey: 'mailer',
    subject: 'mailer',
  } as const;
  // Four preference runs of Mailer this month; the archived send-email workflow
  // ran only in earlier months, so the report has no row for it.
  const report: SimulationAnalyticsReport = {
    kpiBands: {
      researchedBeforeAnswering: null,
      organicChoice: null,
      headToHeadWinRate: null,
      jobCompletion: null,
    },
    metrics: [
      metric({}, 0, 0),
      metric({ ...organic, metric: 'choice' }, 1, 4),
      metric(
        {
          ...organic,
          metric: 'chosen',
          dimension: 'workflow',
          group: ARCHIVED,
        },
        0,
        0,
      ),
    ],
    research: {
      runs: 0,
      researchedRuns: 0,
      rate: null,
      avgSearches: null,
      avgPages: null,
    },
    topicBreakdown: [
      {
        topicId: '11111111-1111-4111-8111-111111111111',
        topicName: 'Transactional email',
        runs: 4,
        chosen: 1,
        mentioned: 2,
        rate: 0.25,
      },
    ],
    effort: [],
    steps: [],
    tokens: [],
    failures: [],
  };
  function contextWith(runs: number): SimulationAnalyticsContext {
    return {
      workflows: [{ id: ARCHIVED, title: 'Old send-email flow', scenarios: 1 }],
      topics: [],
      scenarios: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          workflowId: ARCHIVED,
          topicId: null,
          productKey: 'mailer',
          kind: 'named',
          ask: 'Send a receipt email with Mailer',
          version: 1,
        },
      ],
      products: [
        {
          kind: 'workspace_product',
          key: 'mailer',
          name: 'Mailer',
          archived: false,
        },
      ],
      pairs: [],
      counts: { runs, scenarios: 1, workflows: 1, pairs: 0 },
      steps: [],
    };
  }
  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;
  beforeEach(() => {
    state.context.mockReset();
    state.report.mockReset();
    state.comparison.mockReset();
    state.replace.mockReset();
    state.readContext = (...args) => state.context(...args);
    state.scope = () => ({
      api: vi.fn(),
      scope: {
        userId: 'user-mailer',
        orgId: 'org-mailer',
        workspaceId: 'workspace-mailer',
      },
      enabled: true,
    });
    state.params = new URLSearchParams({ product: 'mailer' });
    state.workspace = {
      id: 'workspace-mailer',
      name: 'Mailer',
      normalizedDomain: 'mailer.example.com',
    };
    // Mailer has two products and no active workflow.
    state.products = [
      { key: 'mailer', name: 'Mailer' },
      { key: 'mailer-broadcasts', name: 'Mailer Broadcasts' },
    ];
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.replace.mockReset();
    state.report.mockResolvedValue(report);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    client.clear();
  });
  async function render() {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <Simulations />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    for (let flush = 0; flush < 2; flush += 1)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
  }
  function clearProduct() {
    const clear = container.querySelector<HTMLButtonElement>(
      '[aria-label="Remove Product filter"]',
    );
    expect(clear).not.toBeNull();
    act(() => clear?.click());
    expect(state.replace).toHaveBeenCalledWith({ product: undefined });
  }

  // Fails if an archived workflow is listed whenever the context names it,
  // even with no run in the period, so it replaces Mailer's By topic table
  // with an empty Workflows table.
  it('shows By topic for Mailer when its only workflow is archived with no run this month', async () => {
    state.context.mockResolvedValue(contextWith(4));
    await render();
    const text = container.textContent;
    expect(text).toContain('By topic');
    expect(text).toContain('Transactional email');
    expect(text).not.toContain('Old send-email flow');
  });

  // Fails if the header hides the product chip whenever the workspace has more
  // than one product, though By topic has no product selector to clear it with.
  it('keeps the Mailer product chip and its clear button beside By topic', async () => {
    state.context.mockResolvedValue(contextWith(4));
    await render();
    expect(container.textContent).toContain('By topic');
    clearProduct();
  });

  // Fails the same way when the chosen product has no run in the period, where
  // the page shows only its no-runs state.
  it('keeps the Mailer product chip and its clear button when it has no runs', async () => {
    state.context.mockResolvedValue(contextWith(0));
    await render();
    expect(container.textContent).not.toContain('By topic');
    clearProduct();
  });
});

describe('competitor link filters', () => {
  const context: SimulationAnalyticsContext = {
    workflows: [],
    topics: [],
    scenarios: [],
    products: [
      {
        kind: 'workspace_product',
        key: 'mailer',
        name: 'Mailer',
        archived: false,
      },
      {
        kind: 'workspace_product',
        key: 'mailer-broadcasts',
        name: 'Mailer Broadcasts',
        archived: false,
      },
    ],
    pairs: [],
    counts: { runs: 4, scenarios: 1, workflows: 0, pairs: 0 },
    steps: [],
  };
  const emptyRate = { count: 0, runs: 0, share: null, interval: null };
  const comparison: Comparison = {
    brands: [],
    rivals: {
      discovered: emptyRate,
      visitedDocs: emptyRate,
      mentioned: emptyRate,
      usedInCode: emptyRate,
      chosen: emptyRate,
    },
    granularity: 'day',
    headToHead: [],
    reasons: [],
    nextCursor: null,
  };
  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;
  beforeEach(() => {
    state.context.mockReset();
    state.report.mockReset();
    state.comparison.mockReset();
    state.replace.mockReset();
    state.readContext = (...args) => state.context(...args);
    state.scope = () => ({
      api: vi.fn(),
      scope: {
        userId: 'user-mailer',
        orgId: 'org-mailer',
        workspaceId: 'workspace-mailer',
      },
      enabled: true,
    });
    state.params = new URLSearchParams({ product: 'mailer' });
    state.workspace = { id: 'workspace-mailer', name: 'Mailer' };
    state.products = [];
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.context.mockReset();
    state.comparison.mockReset();
    state.comparison.mockResolvedValue(comparison);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    client.clear();
  });
  async function flush() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  function render() {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <CompetitorScreen range="28d" now={NOW} params={state.params} />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
    );
  }
  const filtersSent = () =>
    state.comparison.mock.calls.map((call: unknown[]) => call[2]);

  // Fails if a cold ?product=mailer link reads every product's comparison
  // before the context has confirmed Mailer, which can flash broader data.
  it('reads Mailer’s comparison only once the context has confirmed ?product=mailer', async () => {
    let confirm: (value: SimulationAnalyticsContext) => void = () => undefined;
    state.context.mockReturnValue(
      new Promise<SimulationAnalyticsContext>((resolve) => {
        confirm = resolve;
      }),
    );
    render();
    await flush();
    expect(state.comparison).not.toHaveBeenCalled();
    confirm(context);
    await flush();
    expect(filtersSent()).toEqual([
      expect.objectContaining({ productKey: 'mailer' }),
    ]);
  });

  // Fails if a failed context read lets the page fall back to every product's
  // comparison beside the error.
  it('reads no comparison and shows only the error when the context fails for ?product=mailer', async () => {
    state.context.mockRejectedValue(new Error('context unavailable'));
    render();
    await flush();
    await flush();
    expect(state.comparison).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
  });
});

describe('context refresh', () => {
  beforeEach(() => {
    state.readContext = (...args) => refresh.read(...args);
    state.scope = () => ({
      api: refresh.read,
      scope: {
        userId: 'user',
        orgId: 'mailer-org',
        workspaceId: refresh.workspaceId,
      },
      enabled: true,
    });
  });
  function Harness() {
    const query = useAnalyticsContext({ from: refresh.from });
    return <p>{query.data?.counts.runs ?? 'loading'}</p>;
  }
  let root: Root;
  let container: HTMLDivElement;
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  // Fails if filter changes discard this workspace's options, or unrestricted
  // keepPreviousData leaks Mailer's context into a different workspace.
  it('keeps Mailer context across filters and clears it across workspace changes', async () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const context = {
      workflows: [],
      topics: [],
      scenarios: [],
      pairs: [],
      steps: [],
      products: [],
      counts: { runs: 7, workflows: 0, scenarios: 0, pairs: 0 },
    };
    refresh.read
      .mockResolvedValueOnce(context)
      .mockImplementation(() => new Promise(() => {}));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const draw = () =>
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    await act(async () => {
      draw();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toBe('7');
    refresh.from = '2026-11-02T00:00:00.000Z';
    act(draw);
    expect(container.textContent).toBe('7');
    refresh.workspaceId = 'other-workspace';
    act(draw);
    expect(container.textContent).toBe('loading');
    client.clear();
  });
});
