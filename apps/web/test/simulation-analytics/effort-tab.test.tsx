// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SimulationAnalyticsContext,
  SimulationAnalyticsMetric,
  SimulationAnalyticsReport,
  SimulationEfficiency,
} from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { EffortScreen } from '../../features/simulation-analytics/effort-screen';
import { prepareDom } from '../support/render';

const SONNET = '11111111-1111-4111-8111-111111111111';
const CODEX = '33333333-3333-4333-8333-333333333333';
const CONTROL = '44444444-4444-4444-8444-444444444444';
const GEMINI = '55555555-5555-4555-8555-555555555555';
const ROUTE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLOSE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MERGE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ESCALATE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const reads = vi.hoisted(() => ({
  context: vi.fn(),
  report: vi.fn(),
  efficiency: vi.fn(),
}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org-northwind' },
    workspace: { id: 'workspace-northwind', name: 'Northwind' },
  }),
}));
vi.mock('../../api/simulation-analytics/queries', () => ({
  useAnalyticsContext: reads.context,
  useAnalyticsReport: reads.report,
  useEfficiency: reads.efficiency,
}));
vi.mock('../../api/workflows/queries', () => ({
  useAllWorkflows: () => ({
    isError: false,
    data: [
      ['Route a ticket', ROUTE, 'desk', null],
      ['Close a ticket', CLOSE, 'desk', { result: 'done', stoppedBy: null }],
      ['Merge tickets', MERGE, 'desk', null],
      [
        'Escalate a ticket',
        ESCALATE,
        'desk',
        { result: 'stopped', stoppedBy: 'Stopped at sign-in' },
      ],
    ].map(([title, version, productKey, lastAttempt], index) => ({
      id: `workflow-${String(index)}`,
      title,
      productKey,
      lastAttempt,
      currentVersion: { id: version, version: 1 },
    })),
  }),
}));

const pair = (id: string, agent: string, name: string, model: string) => ({
  id,
  agent,
  model,
  agentDisplayName: name,
  modelDisplayName: model,
  runs: 6,
});
const context: SimulationAnalyticsContext = {
  workflows: [],
  topics: [],
  scenarios: [],
  steps: [],
  products: [
    {
      kind: 'workspace_product',
      key: 'desk',
      name: 'Northwind Desk',
      archived: false,
    },
  ],
  pairs: [
    pair(SONNET, 'claude-code', 'Claude Code', 'Sonnet 5.5'),
    pair(CODEX, 'codex', 'Codex', 'GPT-5.4'),
    pair(CONTROL, 'do-nothing', 'Do nothing', 'Nothing'),
  ],
  counts: { runs: 18, workflows: 4, scenarios: 4, pairs: 3 },
};
const measure = (showed: number, runs: number) => ({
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
  periods: [],
  olderSeries: null,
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
      group: 'workflow-0',
      cohort: 'none',
      productKind: null,
      productKey: null,
      value: null,
      measure: measure(2, 2),
    },
    {
      metric: 'got_it_done',
      subject: 'none',
      dimension: 'workflow',
      group: 'workflow-3',
      cohort: 'none',
      productKind: null,
      productKey: null,
      value: null,
      measure: measure(0, 2),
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
      group: 'workflow-0',
      agentModelId: SONNET,
      steps: {
        doneRuns: 2,
        medianSteps: 14,
        medianStepsAfterDeadEnd: 0,
        medianRepeatedSteps: 0,
      },
      tokens: {
        kind: 'per_finished_job',
        doneRuns: 2,
        reachedRuns: 2,
        inputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 500,
        reasoningTokens: null,
        cost: 0.42,
      },
    },
    {
      dimension: 'workflow',
      group: 'workflow-0',
      agentModelId: CODEX,
      steps: {
        doneRuns: 2,
        medianSteps: 10,
        medianStepsAfterDeadEnd: 0,
        medianRepeatedSteps: 0,
      },
      tokens: {
        kind: 'per_finished_job',
        doneRuns: 2,
        reachedRuns: 2,
        inputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 500,
        reasoningTokens: null,
        cost: 0.22,
      },
    },
  ],
  steps: [
    {
      agentModelId: SONNET,
      doneRuns: 5,
      medianSteps: 14,
      medianStepsAfterDeadEnd: 0,
      medianRepeatedSteps: 0,
    },
    {
      agentModelId: CODEX,
      doneRuns: 4,
      medianSteps: 17,
      medianStepsAfterDeadEnd: 0,
      medianRepeatedSteps: 0,
    },
  ],
  tokens: [],
  failures: [],
};
const cell = (
  agentModelId: string,
  doneRuns: number,
  medianSteps: number | null,
  ratio: number | null,
  band: SimulationEfficiency['workflowMatrix'][number]['cells'][number]['band'],
) => ({ agentModelId, doneRuns, medianSteps, ratio, band });
// Codex attempted Route a ticket with 0 completions; never ran Merge tickets.
// Escalate a ticket was stopped and Codex had 0 completions.
const efficiency: SimulationEfficiency = {
  cells: [],
  markers: [],
  points: [],
  workflowMatrix: [
    {
      workflowVersionId: ROUTE,
      idealSteps: 10,
      cells: [
        cell(SONNET, 3, 14, 1.4, 'up_to_1_5x'),
        cell(CODEX, 0, null, null, null),
      ],
    },
    {
      workflowVersionId: CLOSE,
      idealSteps: 4,
      cells: [
        cell(SONNET, 2, 4, 1, 'up_to_1_5x'),
        cell(CODEX, 2, 12, 3, 'over_2x'),
      ],
    },
    {
      workflowVersionId: MERGE,
      idealSteps: null,
      cells: [cell(SONNET, 1, 6, null, null)],
    },
    {
      workflowVersionId: ESCALATE,
      idealSteps: 5,
      cells: [
        cell(SONNET, 2, 18, 3.6, 'over_2x'),
        cell(CODEX, 0, null, null, null),
      ],
    },
  ],
};

const LATEST = '99999999-9999-4999-8999-999999999999';
// Northwind's month once phases are judged: 280 runs, research 88% of the
// time. The latest run split its 21 seconds differently.
const hero: NonNullable<SimulationEfficiency['effortHero']> = {
  dominantPhase: 'research',
  phases: {
    researchSeconds: 171,
    verifySeconds: 17,
    understandSeconds: 7,
    totalSeconds: 195,
    researchShare: 171 / 195,
    verifyShare: 17 / 195,
    understandShare: 7 / 195,
  },
  latestRun: {
    runId: LATEST,
    totalSeconds: 21,
    phases: [
      { phase: 'research', share: 7 / 21, seconds: 7 },
      { phase: 'verify', share: 2 / 21, seconds: 2 },
      { phase: 'understand', share: 12 / 21, seconds: 12 },
    ],
  },
  typicalSucceededSteps: 9,
  failedSteps: 12,
  failedDeltaPercent: 33.3,
  blockedWorkflowCount: 1,
  blockedWorkflowSampleSteps: 3,
  avgCostPerRunUsd: 0.32,
  avgTokensPerRun: 45_800,
  runCount: 280,
};

// One pair's record in one family, from too few runs to rank.
function thin(
  fields: Partial<SimulationAnalyticsMetric>,
): SimulationAnalyticsMetric {
  return {
    subject: 'none',
    dimension: 'agent_model',
    group: SONNET,
    cohort: 'none',
    productKind: null,
    productKey: null,
    value: null,
    metric: 'got_it_done',
    ...fields,
    measure: {
      rate: 0.5,
      enoughRuns: false,
      scenarios: { counted: 1, total: 1 },
      pooled: { rate: 0.5, showed: 1, runs: 2 },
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
}
// Each pair low on runs in one family the Low sample flag reads: Claude Code
// in completion, Codex head-to-head, Gemini CLI in unprompted picks.
const everyFamily: SimulationAnalyticsReport = {
  ...report,
  metrics: [
    thin({ metric: 'got_it_done', group: SONNET }),
    thin({
      metric: 'result',
      subject: 'won',
      cohort: 'head_to_head',
      group: CODEX,
    }),
    thin({
      metric: 'chosen',
      subject: 'northwind',
      cohort: 'not_named',
      productKind: 'workspace_product',
      productKey: 'northwind',
      group: GEMINI,
    }),
    thin({ metric: 'reach', dimension: 'total', group: 'none' }),
  ],
};

describe('the Agent effort tab', () => {
  let served: SimulationAnalyticsReport;
  let root: Root;
  let page: HTMLDivElement;
  beforeEach(() => {
    prepareDom();
    reads.context.mockReset().mockReturnValue({
      data: context,
      isError: false,
      isPlaceholderData: false,
    });
    // Answers with only the families the screen asked for, as the API does,
    // so a card whose family is missing from the screen's list goes empty.
    served = report;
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
    reads.efficiency
      .mockReset()
      .mockReturnValue({ data: efficiency, isError: false });
    page = document.createElement('div');
    document.body.append(page);
    root = createRoot(page);
    render();
  });
  function render(pairs = [SONNET, CODEX]) {
    act(() =>
      root.render(
        <TooltipProvider>
          <EffortScreen
            range="28d"
            now={new Date('2026-12-07T12:00:00.000Z')}
            params={new URLSearchParams({ pair: pairs.join(',') })}
            write={vi.fn()}
          />
        </TooltipProvider>,
      ),
    );
  }
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });
  const tables = () => [...page.querySelectorAll('table')];
  const headersOf = (table: Element | undefined) =>
    [...(table?.querySelectorAll('thead th') ?? [])].map(
      (th) => th.textContent,
    );
  const cellTexts = (table: Element | undefined, name: string) =>
    [
      ...([...(table?.querySelectorAll('tbody tr') ?? [])]
        .find((row) => row.textContent.includes(name))
        ?.querySelectorAll('td') ?? []),
    ].map((td) => td.textContent);

  // Fails if someone drops a family the Low sample flag reads from the tab's
  // report request (say `result`, and Codex's flag disappears) or makes it
  // read `reach` without asking: the tab must draw the same with only its
  // families as with those four.
  it('draws Northwind’s tab the same from only the families it asks for', () => {
    served = everyFamily;
    reads.context.mockReturnValue({
      data: {
        ...context,
        pairs: [
          ...context.pairs,
          pair(GEMINI, 'gemini-cli', 'Gemini CLI', 'Gemini 3 Pro'),
        ],
      },
      isError: false,
      isPlaceholderData: false,
    });
    render([SONNET, CODEX, GEMINI]);
    const asked = page.textContent;
    expect(asked.match(/Low sample/g)).toHaveLength(3);
    reads.report.mockReturnValue({ data: everyFamily, isError: false });
    render([SONNET, CODEX, GEMINI]);
    expect(asked).toBe(page.textContent);
  });

  // Fails if a matrix job drops its product subtitle beside ideal steps,
  // conflates an attempted 0-completion cell with never-run "—", leaks
  // unfiltered workspace-level stop reasons into matrix cells, or gives the
  // control agent a column.
  it('shows Northwind’s jobs by agent with product context, period-scoped failure cues, and dashes for never-run cells', () => {
    expect(reads.efficiency).toHaveBeenCalledWith(
      expect.objectContaining({ agentModelId: `${SONNET},${CODEX}` }),
    );
    const [matrix] = tables();
    const matrixHeaders = headersOf(matrix);
    expect(matrixHeaders).not.toContain('Do nothingNothing');
    expect(matrixHeaders).toHaveLength(3);
    const route = cellTexts(matrix, 'Route a ticket');
    expect(route[0]).toContain('Ideal 10 steps');
    const ticketRow = [...(matrix?.querySelectorAll('tbody tr') ?? [])].find(
      (row) => row.textContent.includes('Route a ticket'),
    );
    expect(
      ticketRow?.querySelector('[data-slot="badge"][data-variant="neutral"]')
        ?.textContent,
    ).toBe('Northwind Desk');
    expect(route[1]).toBe('1.4×14 steps');
    expect(route[2]).toBe('Didn’t finish');
    // Unfiltered workflow.lastAttempt ("Stopped at sign-in") must not leak into Codex's matrix cell.
    const escalate = cellTexts(matrix, 'Escalate a ticket');
    expect(escalate[2]).toBe('Didn’t finish');
    const merge = cellTexts(matrix, 'Merge tickets');
    expect(merge[1]).toBe('6 steps');
    expect(merge[2]).toBe('—');
    expect(page.querySelector('[aria-label="Effort bands"]')?.textContent).toBe(
      'Up to 1.5×1.5–2×Over 2×',
    );
  });

  // Fails if Effort by workflow disappears, fabricates a cross-agent median
  // or permanent "—" Time column, leaks unfiltered workspace lastAttempt stop
  // reasons into the period table, or Effort by agent and model brings back
  // the extra Band column.
  it('shows period-scoped Effort by workflow with per-agent step spread and no blank Time or Band columns', () => {
    const [, byWorkflow, byAgent] = tables();
    expect(headersOf(byWorkflow)).toEqual([
      'Workflow',
      'Outcome',
      'Steps per run',
      'Cost',
    ]);
    const route = cellTexts(byWorkflow, 'Route a ticket');
    expect(route[0]).toContain('Northwind Desk');
    expect(route[1]).toContain('Did the job');
    expect(route[1]).toContain('2 of 2 runs');
    // Truthful spread across agents (10–14), never a synthetic median (12).
    expect(route[2]).toBe('10–14');
    expect(route[3]).toBe('$0.32');
    const escalate = cellTexts(byWorkflow, 'Escalate a ticket');
    expect(escalate[1]).toContain('Didn’t finish');
    expect(escalate[1]).toContain('0 of 2 runs');
    expect(escalate[1]).not.toContain('Stopped at sign-in');
    expect(escalate[1]).not.toContain('Couldn’t start');

    // Effort by agent and model has 5 columns and no Band column.
    const agentHeaders = headersOf(byAgent);
    expect(agentHeaders).toHaveLength(5);
    expect(agentHeaders).not.toContain('Band');
    expect(byAgent?.textContent).not.toContain('Up to 1.5×');
    expect(byAgent?.textContent).not.toContain('Over 2×');
  });

  // Fails if the hero shows without a counted run, loses the dominant
  // phase's share, the step strip or the latest run's link, brings back the
  // latest run's own phase block, or builds the phase legend from anything
  // but the period's numbers.
  it('heads Northwind’s tab with where agents spend their time, once it is measured', () => {
    expect(page.textContent).not.toContain('The big picture');
    reads.efficiency.mockReturnValue({
      data: { ...efficiency, effortHero: hero },
      isError: false,
    });
    render();
    expect(page.querySelector('h2')?.textContent).toBe(
      '88% of an agent’s time goes to research.',
    );
    expect(page.textContent).toContain(
      'Good runs finish in about 9 steps. Failed runs take 12, and one workflow never gets done.',
    );
    const cells = [
      ...page.querySelectorAll(
        '[aria-label="Effort in numbers"] [data-slot="kpi-cell"]',
      ),
    ].map((cell) => cell.textContent);
    expect(cells).toEqual([
      'Typical job9stepsWhen the run succeeds',
      'Failed run12steps+33% vs a good run',
      'Can’t finish1workflowThe last run stopped after 3 steps',
      'Cost per run$0.32about 45.8K tokens · 280 runs',
    ]);
    expect(
      [...page.querySelectorAll('a')]
        .find((link) => link.textContent === 'Open the latest run')
        ?.getAttribute('href'),
    ).toBe(`/executions/${LATEST}`);
    expect(
      page.querySelector('[role="img"][aria-label^="Research 88%"]'),
    ).not.toBeNull();
    const legends = [...page.querySelectorAll('ul')].filter((list) =>
      list.textContent.startsWith('Research'),
    );
    expect(
      legends.map((legend) =>
        [...legend.querySelectorAll('li')].map((row) => row.textContent),
      ),
    ).toEqual([['Research88%2m 51s', 'Verify9%17s', 'Understand4%7s']]);
    expect(
      page.querySelectorAll('[role="img"][aria-label^="Research"]'),
    ).toHaveLength(1);
    expect(page.textContent).toContain('280 runs, by phase');
    expect(page.textContent).not.toContain('Latest run, by phase');
  });

  // Fails if someone drops the untimed summary or restores the zero-step failure and delta sentences.
  it('compares Northwind’s steps by outcome before phase timing is available', () => {
    reads.efficiency.mockReturnValue({
      data: {
        ...efficiency,
        effortHero: {
          ...hero,
          dominantPhase: null,
          latestRun: null,
          typicalSucceededSteps: 1,
          failedSteps: 0,
          failedDeltaPercent: -100,
          blockedWorkflowSampleSteps: 0,
        },
      },
      isError: false,
    });
    render();
    expect(page.querySelector('h2')?.textContent).toBe(
      '1 workflow went unfinished.',
    );
    expect(page.textContent).toContain('Typical steps by outcome');
    expect(page.textContent).toContain('Successful runs1 step');
    expect(page.textContent).toContain('Failed runsStopped before step 1');
    expect(page.textContent).toContain(
      'Failed runs stopped before taking a step',
    );
    expect(page.textContent).not.toMatch(
      /failed runs take 0|100% vs a good run|stopped after 0 steps|Good runs finish in about 1 step/i,
    );
  });
});
