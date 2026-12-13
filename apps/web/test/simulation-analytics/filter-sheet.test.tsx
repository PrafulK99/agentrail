// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SimulationAnalyticsContext } from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { TopBarActionsContext } from '../../components/layout/top-bar-actions';
import { prepareDom } from '../support/render';
import { AnalyticsFilters } from '../../features/simulation-analytics/filter-sheet';
import type { AnalyticsView } from '../../features/simulation-analytics/filters';

const SONNET = '11111111-1111-4111-8111-111111111111';
const OPUS = '22222222-2222-4222-8222-222222222222';
const CODEX = '33333333-3333-4333-8333-333333333333';
const CONTROL = '44444444-4444-4444-8444-444444444444';

const context: SimulationAnalyticsContext = {
  workflows: [],
  topics: [],
  scenarios: [],
  steps: [],
  products: [],
  counts: { runs: 9, workflows: 0, scenarios: 1, pairs: 4 },
  pairs: [
    {
      id: SONNET,
      agent: 'claude-code',
      model: 'sonnet',
      agentDisplayName: 'Claude Code',
      modelDisplayName: 'Sonnet 5.5',
      runs: 4,
    },
    {
      id: OPUS,
      agent: 'claude-code',
      model: 'opus',
      agentDisplayName: 'Claude Code',
      modelDisplayName: 'Opus 5.5',
      runs: 2,
    },
    {
      id: CODEX,
      agent: 'codex',
      model: 'gpt',
      agentDisplayName: 'Codex',
      modelDisplayName: 'GPT-5.4',
      runs: 3,
    },
    {
      id: CONTROL,
      agent: 'do-nothing',
      model: 'none',
      agentDisplayName: 'Do nothing',
      modelDisplayName: 'None',
      runs: 1,
    },
  ],
};
const loaded = { data: [], isError: false, isPending: false };
const reads = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('../../api/simulation-analytics/queries', () => ({
  useAnalyticsContext: reads.context,
}));
vi.mock('../../api/topics/queries', () => ({ useAllTopics: () => loaded }));
vi.mock('../../api/tags/queries', () => ({ useAllTags: () => loaded }));

describe('the shared filter sheet', () => {
  let root: Root;
  let page: HTMLDivElement;
  let topBar: HTMLDivElement;
  const write = vi.fn();
  beforeEach(() => {
    prepareDom();
    reads.context
      .mockReset()
      .mockReturnValue({ data: context, isError: false });
    write.mockReset();
    page = document.createElement('div');
    topBar = document.createElement('div');
    document.body.append(topBar, page);
    root = createRoot(page);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });
  function open(params: URLSearchParams, view: AnalyticsView = 'simulations') {
    act(() =>
      root.render(
        <TooltipProvider>
          <TopBarActionsContext value={topBar}>
            <AnalyticsFilters
              view={view}
              params={params}
              range="28d"
              now={new Date('2026-12-07T12:00:00.000Z')}
              write={write}
            />
          </TopBarActionsContext>
        </TooltipProvider>,
      ),
    );
    act(() => topBar.querySelector('button')?.click());
  }
  const button = (text: string) => {
    const found = [...document.body.querySelectorAll('button')].find(
      (one) => one.textContent === text,
    );
    if (found === undefined) throw new Error(`No ${text} button`);
    return found;
  };
  const box = (label: string) => {
    const found = [...document.body.querySelectorAll('label')].find((one) =>
      one.textContent.startsWith(label),
    );
    const id = found?.getAttribute('for');
    const control = id ? document.getElementById(id) : null;
    if (control === null) throw new Error(`No ${label} box`);
    return control;
  };

  // Fails if the range button stops showing the range, the control agent is
  // listed, Show results stops sending the models as one comma-separated
  // `pair` with the slider's range, or the sheet stays open.
  it('sends Northwind’s chosen range and models in one write, never listing the do-nothing agent', () => {
    open(new URLSearchParams());
    expect(topBar.textContent).toContain('Nov 16 – Dec 7');
    const sheet = document.body.querySelector('[role="dialog"]');
    expect(sheet?.textContent).toContain('All agents and models');
    expect(sheet?.textContent).toContain('Sonnet 5.54');
    expect(sheet?.textContent).not.toContain('Do nothing');
    expect(box('Claude Code').getAttribute('data-state')).toBe('checked');
    act(() => box('GPT-5.4').click());
    act(() => box('Opus 5.5').click());
    expect(box('Claude Code').getAttribute('data-state')).toBe('indeterminate');
    act(() => button('3 months').click());
    act(() => button('Show results').click());
    expect(write).toHaveBeenCalledWith({
      period: '90d',
      pair: SONNET,
      topic: undefined,
      tag: undefined,
      mcp: undefined,
      interrupted: undefined,
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  // Fails if an agent's row in the Agents list stops showing the agent's mark.
  it('shows Northwind’s agents with their marks', () => {
    open(new URLSearchParams());
    for (const agent of ['Claude Code', 'Codex']) {
      const row = box(agent).closest('[data-slot="field"]');
      expect(row?.querySelector('[data-slot="logo-mark"]')).not.toBeNull();
    }
  });

  // Fails if Reset stops clearing the tab's filters, or the count badge
  // counts the range the button already shows.
  it('resets Northwind’s Competitors filters to every agent over 4 weeks', () => {
    const params = new URLSearchParams({
      period: '7d',
      pair: CODEX,
      cohort: 'named',
    });
    open(params, 'competitors');
    expect(topBar.querySelector('[data-slot="count-badge"]')?.textContent).toBe(
      '2',
    );
    expect(box('All agents and models').getAttribute('data-state')).toBe(
      'unchecked',
    );
    act(() => button('Reset').click());
    expect(box('All agents and models').getAttribute('data-state')).toBe(
      'checked',
    );
    act(() => button('Show results').click());
    expect(write).toHaveBeenCalledWith({
      period: undefined,
      pair: undefined,
      cohort: undefined,
      product: undefined,
    });
  });
});
