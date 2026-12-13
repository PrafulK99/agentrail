// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SimulationAnalyticsMetric,
  SimulationAnalyticsReport,
} from '@agentrail/contracts';
import { workflowCopy as copy } from '../../features/workflows/copy';
import { WorkflowResults } from '../../features/workflows/results';
import { prepareDom, render } from '../support/render';

const reads = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('../../api/simulation-analytics/queries', () => ({
  useAnalyticsReport: reads.report,
}));

function total(
  metric: SimulationAnalyticsMetric['metric'],
  showed: number,
  runs: number,
): SimulationAnalyticsMetric {
  return {
    metric,
    subject: 'none',
    dimension: 'total',
    group: 'none',
    cohort: 'none',
    productKind: null,
    productKey: null,
    value: null,
    measure: {
      rate: showed / runs,
      enoughRuns: true,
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
      periods: [],
      olderSeries: null,
    },
  };
}

// Northwind's month: 8 of 10 judged runs reached the job, 6 of 8 finished
// it, and two families the card does not read.
const everyFamily: SimulationAnalyticsReport = {
  metrics: [
    total('reach', 8, 10),
    total('got_it_done', 6, 8),
    total('chosen', 3, 10),
    total('result', 2, 5),
  ],
  kpiBands: {
    researchedBeforeAnswering: null,
    organicChoice: null,
    headToHeadWinRate: null,
    jobCompletion: null,
  },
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

const answer = (report: SimulationAnalyticsReport) => ({
  data: report,
  isError: false,
  isPending: false,
});

describe('a workflow’s results', () => {
  let unmount: () => void = () => undefined;
  beforeEach(() => {
    prepareDom();
    reads.report.mockReset();
  });
  afterEach(() => {
    unmount();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  // Fails if someone drops `reach` or `got_it_done` from the card's report
  // request (its figure turns to a dash), or makes it read `chosen` or
  // `result` without asking for them: the card must draw the same with only
  // its families, answered as the API answers, as with these four.
  it('draws Northwind’s results the same from only the families it asks for', async () => {
    const card = <WorkflowResults workflowId="workflow-northwind" />;
    reads.report.mockImplementation((asked: { metrics: readonly string[] }) =>
      answer({
        ...everyFamily,
        metrics: everyFamily.metrics.filter((row) =>
          asked.metrics.includes(row.metric),
        ),
      }),
    );
    const only = await render(card);
    const asked = only.container.textContent;
    only.unmount();
    expect(asked).toContain(copy.ofJudged(8, 10));
    reads.report.mockReturnValue(answer(everyFamily));
    const whole = await render(card);
    unmount = whole.unmount;
    expect(asked).toBe(whole.container.textContent);
  });
});
