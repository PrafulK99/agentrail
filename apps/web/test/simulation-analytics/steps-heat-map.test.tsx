// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import type {
  SimulationAnalyticsContext,
  SimulationEfficiency,
} from '@agentrail/contracts';
import { StepsHeatMap } from '../../features/optimisation/steps-heat-map';
import { prepareDom, render, button, click, settle } from '../support/render';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
// The heat map lists no recommendations.
vi.mock('../../api/recommendations/queries', () => ({
  useAllRecommendations: () => ({ data: [] }),
}));
vi.mock('../../api/simulation-analytics/queries', () => ({
  useEfficiency: () => ({
    data: efficiencyData,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useAnalyticsContext: () => ({
    data: contextData,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  usePlaces: () => ({
    data: undefined,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

let efficiencyData: SimulationEfficiency;
let contextData: SimulationAnalyticsContext;

describe('steps heat map', () => {
  let mounted: Awaited<ReturnType<typeof render>> | undefined;

  beforeEach(() => {
    prepareDom();
    efficiencyData = {
      cells: [
        {
          scenarioId: 'sc-1',
          workflowAsk: true,
          agentModelId: 'am-1',
          doneRuns: 0,
          medianSteps: null,
        },
      ],
      markers: [],
      workflowMatrix: [],
      points: [],
    };
    contextData = {
      workflows: [],
      topics: [],
      scenarios: [
        {
          id: 'sc-1',
          workflowId: null,
          topicId: null,
          productKey: 'northwind',
          kind: 'named',
          ask: 'Create a Northwind runner pool',
          version: 1,
        },
      ],
      pairs: [
        {
          id: 'am-1',
          agent: 'claude_code',
          model: 'claude-opus-5-5',
          agentDisplayName: 'Claude Code',
          modelDisplayName: 'Opus 5.5',
          runs: 4,
        },
      ],
      steps: [],
      counts: { runs: 1, workflows: 0, scenarios: 1, pairs: 1 },
      products: [],
    };
  });

  afterEach(() => {
    mounted?.unmount();
    document.body.innerHTML = '';
  });

  // Fails if StepsHeatMap hides the "Show N unrun" toggle when every returned
  // cell has zero done runs, or fails to reveal those rows when toggled on.
  it('shows the unrun toggle and reveals rows when all returned cells have zero done runs', async () => {
    mounted = await render(
      <StepsHeatMap
        query={{
          from: '2026-11-01T00:00:00.000Z',
          to: '2026-11-27T00:00:00.000Z',
          interval: 'week',
        }}
      />,
    );
    expect(mounted.container.textContent).toContain(
      'No runs that did the job yet',
    );
    const toggle = button(mounted.container, 'Show 1 unrun');
    expect(mounted.container.textContent).not.toContain(
      'Create a Northwind runner pool',
    );

    await click(toggle);
    await settle();
    expect(mounted.container.textContent).toContain(
      'Create a Northwind runner pool',
    );
    expect(mounted.container.textContent).toContain('Hide unrun');
  });
});
