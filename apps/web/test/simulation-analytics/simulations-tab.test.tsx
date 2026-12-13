// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SimulationAnalyticsContext,
  SimulationAnalyticsMetric,
  SimulationAnalyticsReport,
} from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { AnalyticsScreen } from '../../features/simulation-analytics/screen';
import { prepareDom } from '../support/render';

const SONNET = '11111111-1111-4111-8111-111111111111';
const CODEX = '33333333-3333-4333-8333-333333333333';
const CONTROL = '44444444-4444-4444-8444-444444444444';
const TOPIC = '55555555-5555-4555-8555-555555555555';

const reads = vi.hoisted(() => ({
  context: vi.fn(),
  report: vi.fn(),
  params: new URLSearchParams(),
  write: vi.fn(),
}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org-northwind' },
    workspace: {
      id: 'workspace-northwind',
      name: 'Northwind',
      normalizedDomain: 'northwind.example.com',
    },
  }),
}));
vi.mock('../../api/simulation-analytics/queries', () => ({
  useAnalyticsContext: reads.context,
  useAnalyticsReport: reads.report,
}));
vi.mock('../../api/workflows/queries', () => ({
  useAllWorkflows: () => ({ data: [], isError: false }),
  useWorkflowOptions: () => ({
    data: { products: [{ key: 'northwind', name: 'Northwind' }] },
    isError: false,
  }),
}));

function rate(showed: number, runs: number, enoughRuns = true) {
  return {
    rate: showed / runs,
    enoughRuns,
    scenarios: { counted: 1, total: 1 },
    pooled: { rate: showed / runs, showed, runs },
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
  enoughRuns = true,
): SimulationAnalyticsMetric {
  return {
    metric: 'chosen',
    subject: 'northwind',
    dimension: 'total',
    group: 'none',
    cohort: 'not_named',
    productKind: 'workspace_product',
    productKey: 'northwind',
    value: null,
    ...fields,
    measure: {
      ...rate(showed, runs, enoughRuns),
      periods: [],
      olderSeries: null,
    },
  };
}
const pair = (id: string, agent: string, name: string, model: string) => ({
  id,
  agent,
  model,
  agentDisplayName: name,
  modelDisplayName: model,
  runs: 10,
});
// Northwind's month: Claude Code picked it 3 of 10 times unprompted, Codex
// 1 of 10 on too few runs, and Contoso won 6 of 10 organic choices.
const context: SimulationAnalyticsContext = {
  workflows: [],
  topics: [],
  scenarios: [],
  steps: [],
  products: [
    {
      kind: 'workspace_product',
      key: 'northwind',
      name: 'Northwind',
      archived: false,
    },
    {
      kind: 'competitor',
      key: 'contoso.example.com',
      name: 'Contoso',
      archived: false,
    },
  ],
  pairs: [
    pair(SONNET, 'claude-code', 'Claude Code', 'Sonnet 5.5'),
    pair(CODEX, 'codex', 'Codex', 'GPT-5.4'),
    pair(CONTROL, 'do-nothing', 'Do nothing', 'Nothing'),
  ],
  counts: { runs: 30, workflows: 0, scenarios: 2, pairs: 3 },
};
const report: SimulationAnalyticsReport = {
  kpiBands: {
    researchedBeforeAnswering: 'strong',
    organicChoice: 'losing',
    headToHeadWinRate: null,
    jobCompletion: null,
  },
  metrics: [
    metric({}, 4, 20),
    metric({ dimension: 'agent_model', group: SONNET }, 3, 10),
    metric({ dimension: 'agent_model', group: CODEX }, 1, 10, false),
    metric({ metric: 'choice' }, 4, 10),
    metric(
      {
        metric: 'choice',
        subject: 'contoso.example.com',
        productKind: 'competitor',
        productKey: 'contoso.example.com',
      },
      6,
      10,
    ),
  ],
  research: {
    runs: 10,
    researchedRuns: 9,
    rate: 0.9,
    avgSearches: 2,
    avgPages: 3,
  },
  topicBreakdown: [
    {
      topicId: TOPIC,
      topicName: 'Ticket routing',
      runs: 20,
      chosen: 4,
      mentioned: 9,
      rate: 0.2,
    },
  ],
  effort: [],
  steps: [
    {
      agentModelId: SONNET,
      doneRuns: 8,
      medianSteps: 14,
      medianStepsAfterDeadEnd: 0,
      medianRepeatedSteps: 0,
    },
  ],
  tokens: [],
  failures: [],
};

// The tab's four families with rows its readers pick up (completion and
// head-to-head, overall and per pair, beside the fixture's choices), and
// reach, which it does not read.
const everyFamily: SimulationAnalyticsReport = {
  ...report,
  metrics: [
    ...report.metrics,
    metric({ metric: 'got_it_done', subject: 'none', cohort: 'none' }, 7, 8),
    metric(
      {
        metric: 'got_it_done',
        subject: 'none',
        cohort: 'none',
        dimension: 'agent_model',
        group: SONNET,
      },
      6,
      8,
    ),
    metric({ metric: 'result', subject: 'won', cohort: 'head_to_head' }, 2, 5),
    metric({ metric: 'result', subject: 'lost', cohort: 'head_to_head' }, 3, 5),
    metric(
      {
        metric: 'result',
        subject: 'won',
        cohort: 'head_to_head',
        dimension: 'agent_model',
        group: SONNET,
      },
      2,
      5,
    ),
    metric({ metric: 'reach', subject: 'none', cohort: 'none' }, 8, 10),
  ],
};

describe('the Simulations tab', () => {
  let served: SimulationAnalyticsReport;
  let root: Root;
  let page: HTMLDivElement;
  beforeEach(() => {
    prepareDom();
    reads.params = new URLSearchParams();
    reads.write.mockReset();
    reads.context.mockReset().mockReturnValue({
      data: context,
      isError: false,
      isPending: false,
      isPlaceholderData: false,
    });
    served = report;
    // Answers with only the families the screen asked for, as the API does,
    // so a card whose family is missing from the screen's list goes empty.
    reads.report
      .mockReset()
      .mockImplementation((asked: { metrics: readonly string[] }) => ({
        data: {
          ...served,
          metrics: served.metrics.filter((row) =>
            asked.metrics.includes(row.metric),
          ),
        },
        isError: false,
      }));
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
          <AnalyticsScreen
            range="28d"
            now={new Date('2026-12-07T12:00:00.000Z')}
            params={reads.params}
            write={reads.write}
          />
        </TooltipProvider>,
      ),
    );
  }
  const card = (label: string) =>
    [...page.querySelectorAll('[data-slot="kpi-cell"]')].find((one) =>
      one.textContent.startsWith(label),
    )?.textContent;

  // Fails if someone drops a family the tab reads from its report request
  // (say `result`, and the head-to-head share empties) or makes it read
  // `reach` without asking: the tab must draw the same with only its families
  // as with those five.
  it('draws Northwind’s tab the same from only the families it asks for', () => {
    render();
    const withoutCompletion = page.textContent;
    served = everyFamily;
    render();
    const asked = page.textContent;
    // The completion and head-to-head rows show, so the comparison below
    // reads them.
    expect(asked).not.toBe(withoutCompletion);
    reads.report.mockReturnValue({ data: everyFamily, isError: false });
    render();
    expect(asked).toBe(page.textContent);
  });

  // Fails if a KPI stops showing the band the API sent, shows one it did
  // not send, or the strip reorders.
  it('shows the API’s band on each of Northwind’s KPI cards', () => {
    render();
    expect(card('Researched before answering')).toContain('Strong');
    expect(card('Organic choice')).toContain('Losing');
    expect(card('Head-to-head win rate')).not.toMatch(
      /Losing|Light|Winning|Strong/,
    );
  });

  // Fails if the takeaway stops reading the bands under the strip, keeps a
  // "but" with nothing before it, or its link stops reaching Who wins.
  it('says under the strip what Northwind’s bands add up to, linking to Who wins', () => {
    render();
    const note = page.querySelector('[role="note"]');
    expect(note?.textContent).toBe(
      'Few agents pick you unless you’re named.See who they pick instead',
    );
    const link = note?.querySelector('a');
    expect(link?.getAttribute('href')).toBe('#who-wins');
    expect(page.querySelector('section#who-wins h2')?.textContent).toBe(
      'Who wins',
    );
  });

  // Fails if the takeaway's link scrolls to Who wins but leaves it on the
  // Branded choices the reader had picked instead of the Organic ones.
  it('switches Who wins to Organic when Northwind’s reader follows the takeaway', () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    reads.params = new URLSearchParams({ choice: 'named' });
    render();
    const link = page.querySelector('[role="note"] a');
    act(() => {
      link?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
    });
    expect(reads.write).toHaveBeenCalledWith({ choice: undefined });
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  // Fails if the do-nothing agent gets a row, the Agents filter stops
  // narrowing the rows, or a low-sample pair loses its tag.
  it('draws one row per real agent and model, narrowed by the Agents filter', () => {
    render();
    const agents = page.querySelector('td[data-share]')?.closest('table');
    expect(agents?.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(agents?.textContent).not.toContain('Do nothing');
    expect(agents?.textContent).toContain('30.0%');
    const codex = [...(agents?.querySelectorAll('tbody tr') ?? [])].find(
      (one) => one.textContent.includes('Codex'),
    );
    expect(codex?.textContent).toContain('Low sample');
    reads.params = new URLSearchParams({ pair: CODEX });
    render();
    const narrowed = page.querySelector('td[data-share]')?.closest('table');
    expect(narrowed?.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(narrowed?.textContent).toContain('Codex');
  });

  // Fails if Who wins rows open the run inspector again, lose their rank, or
  // Reasons against and the By agent and model table come back; or By topic
  // goes for a workspace whose runs belong to no workflow.
  it('ranks Who wins without opening runs, keeps By topic and drops the removed sections', () => {
    render();
    const wins = page.querySelector('[data-tour="wins"] ol');
    expect(wins?.querySelector('button')).toBeNull();
    expect(
      [...(wins?.querySelectorAll('li') ?? [])].map((row) => row.textContent),
    ).toEqual([
      expect.stringMatching(/^1.*Contoso/),
      expect.stringMatching(/^2.*Northwind/),
    ]);
    expect(page.textContent).toContain('By topic');
    expect(page.textContent).toContain('Ticket routing');
    expect(page.textContent).not.toContain('Reasons against');
    expect(page.textContent).not.toContain('By agent and model');
    expect(page.textContent).not.toContain('Runs behind this number');
  });

  // Fails if Who wins re-introduces Unlisted/Archived pills or the judged-runs
  // count in the header, stops ranking DIY/No choice/Other together with named
  // products, or moves the flat-series Over time note outside the chart plot.
  it('ranks all Who wins outcomes together without pills/meta and places the flat trend note inside the plot', () => {
    const WEEK = '2026-11-23T00:00:00.000Z';
    const flatMetrics: SimulationAnalyticsMetric[] = [
      {
        ...metric({ dimension: 'total', metric: 'chosen' }, 0, 20),
        measure: {
          ...rate(0, 20),
          periods: [{ period: WEEK, rate: rate(0, 20), change: null }],
          olderSeries: null,
        },
      },
      {
        ...metric({ dimension: 'agent_model', group: SONNET }, 0, 10),
        measure: {
          ...rate(0, 10),
          periods: [{ period: WEEK, rate: rate(0, 10), change: null }],
          olderSeries: null,
        },
      },
      metric(
        {
          metric: 'choice',
          subject: 'none',
          productKind: null,
          productKey: null,
          value: 'diy_built_own',
        },
        12,
        20,
      ),
      metric(
        {
          metric: 'choice',
          subject: 'none',
          productKind: null,
          productKey: null,
          value: 'no_choice',
        },
        5,
        20,
      ),
      metric(
        {
          metric: 'choice',
          subject: 'contoso.example.com',
          productKind: 'competitor',
          productKey: 'contoso.example.com',
        },
        2,
        20,
      ),
      metric(
        {
          metric: 'choice',
          subject: 'browserbase',
          productKind: 'unlisted',
          productKey: null,
          value: 'Browserbase',
        },
        1,
        20,
      ),
    ];
    reads.context.mockReturnValue({
      data: {
        ...context,
        products: [
          context.products[0],
          {
            kind: 'competitor',
            key: 'contoso.example.com',
            name: 'Contoso',
            archived: true,
          },
        ],
      },
      isError: false,
      isPending: false,
      isPlaceholderData: false,
    });
    reads.report.mockReturnValue({
      data: { ...report, metrics: flatMetrics },
      isError: false,
    });
    render();
    const whoWinsSection = page.querySelector('section#who-wins');
    expect(whoWinsSection?.textContent).not.toContain('judged runs');
    expect(whoWinsSection?.textContent).not.toContain('Unlisted');
    expect(whoWinsSection?.textContent).not.toContain('Archived');
    const items = [...(whoWinsSection?.querySelectorAll('ol li') ?? [])].map(
      (row) => row.textContent,
    );
    expect(items).toEqual([
      expect.stringMatching(/^1Built own \(DIY\)/),
      expect.stringMatching(/^2No choice/),
      expect.stringMatching(/^3.*Contoso/),
      expect.stringMatching(/^4.*Browserbase/),
    ]);
    const plot = page.querySelector('[data-slot="trend-plot"]');
    const flatNote = plot?.querySelector('[data-slot="trend-flat-note"]');
    expect(flatNote?.textContent).toContain('No unprompted picks yet');
    expect(flatNote?.textContent).toContain('0 of 20 runs');
  });
});
