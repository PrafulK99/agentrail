import { describe, expect, it } from 'vitest';
import type { SimulationAnalyticsContext } from '@agentrail/contracts';
import {
  activeFilterCount,
  agentChecked,
  agentGroups,
  agentToolPeriod,
  draftChanges,
  rangeWindow,
  readDraft,
  readRange,
  resetDraft,
  toggleAgent,
  toggleModel,
  viewHref,
} from './filters';

type Pair = SimulationAnalyticsContext['pairs'][number];
const pair = (id: string, agent: string, model: string): Pair => ({
  id,
  agent,
  model,
  agentDisplayName: agent === 'claude-code' ? 'Claude Code' : agent,
  modelDisplayName: model,
  runs: 3,
});
const sonnet = pair(
  '11111111-1111-4111-8111-111111111111',
  'claude-code',
  'Sonnet',
);
const opus = pair(
  '22222222-2222-4222-8222-222222222222',
  'claude-code',
  'Opus',
);
const codex = pair('33333333-3333-4333-8333-333333333333', 'codex', 'GPT');
const control = pair(
  '44444444-4444-4444-8444-444444444444',
  'do-nothing',
  'none',
);
const pairs = [sonnet, opus, codex, control];
const all = [sonnet.id, opus.id, codex.id];

describe('the shared range', () => {
  // A Monday, so the weekly ranges start today.
  const now = new Date('2026-12-07T12:00:00.000Z');

  // Fails if a stop maps to the wrong simulation window, or Real traffic's
  // `period` stops following the slider.
  it('maps 7 days, 4 weeks and 3 months to Northwind’s simulation window and Real traffic period', () => {
    expect(rangeWindow('7d', now)).toEqual({
      from: '2026-12-01T00:00:00.000Z',
      to: now.toISOString(),
      interval: 'day',
    });
    expect(rangeWindow('28d', now)).toMatchObject({
      from: '2026-11-16T00:00:00.000Z',
      interval: 'week',
    });
    expect(rangeWindow('90d', now)).toMatchObject({
      from: '2026-09-14T00:00:00.000Z',
      interval: 'week',
    });
    expect(agentToolPeriod('7d')).toBe('7d');
    expect(agentToolPeriod('28d')).toBe('28d');
    expect(agentToolPeriod('90d')).toBe('90d');
  });

  // Fails if an old link's range (Real traffic's 24h, Simulations' month) is
  // read as a valid stop instead of reaching the invalid-link alert.
  it('reads 4 weeks by default and refuses ranges the slider does not have', () => {
    expect(readRange(new URLSearchParams())).toBe('28d');
    expect(readRange(new URLSearchParams({ period: '90d' }))).toBe('90d');
    expect(readRange(new URLSearchParams({ period: '24h' }))).toBeNull();
    expect(readRange(new URLSearchParams({ period: 'month' }))).toBeNull();
  });
});

describe('the Agents filter', () => {
  // Fails if the control agent is listed, or models stop nesting under
  // their agent.
  it('lists Northwind’s real agents with their models, never the do-nothing agent', () => {
    expect(
      agentGroups(pairs).map((group) => [
        group.name,
        group.models.map((model) => model.modelDisplayName),
      ]),
    ).toEqual([
      ['Claude Code', ['Sonnet', 'Opus']],
      ['codex', ['GPT']],
    ]);
  });

  // Fails if ticking an agent stops taking all its models, a partly chosen
  // agent loses its half-filled box, or every model ticked stays a filter.
  it('ticks an agent’s models together and half-fills a partly chosen agent', () => {
    const [claude, gpt] = agentGroups(pairs);
    if (claude === undefined || gpt === undefined) throw new Error('groups');
    const onlyCodex = toggleAgent([], claude, all);
    expect(onlyCodex).toEqual([codex.id]);
    expect(agentChecked(onlyCodex, claude)).toBe(false);
    const withSonnet = toggleModel(onlyCodex, sonnet.id, all);
    expect(withSonnet).toEqual([sonnet.id, codex.id]);
    expect(agentChecked(withSonnet, claude)).toBe('indeterminate');
    expect(toggleAgent(withSonnet, claude, all)).toEqual([]);
  });
});

describe('the filter draft', () => {
  // Fails if Show results stops sending the chosen models as one
  // comma-separated `pair`, or writes a group the open tab does not have.
  it('writes Northwind’s chosen models as one list and only the tab’s groups', () => {
    const draft = {
      ...readDraft(new URLSearchParams()),
      period: '90d' as const,
      pair: [sonnet.id, codex.id],
      topic: 'topic-1',
    };
    expect(draftChanges(draft, 'simulations')).toEqual({
      period: '90d',
      pair: `${sonnet.id},${codex.id}`,
      topic: 'topic-1',
      tag: undefined,
      mcp: undefined,
      interrupted: undefined,
    });
    expect(draftChanges(draft, 'agent-tools')).toEqual({ period: '90d' });
  });

  // Fails if Reset leaves the tab's filters on, or clears another tab's.
  it('resets only the open tab’s groups', () => {
    const params = new URLSearchParams({
      period: '7d',
      pair: codex.id,
      topic: 'topic-1',
      cohort: 'named',
    });
    const reset = resetDraft(readDraft(params), 'simulations');
    expect(draftChanges(reset, 'simulations')).toEqual({
      period: undefined,
      pair: undefined,
      topic: undefined,
      tag: undefined,
      mcp: undefined,
      interrupted: undefined,
    });
    expect(reset.cohort).toBe('named');
    expect(activeFilterCount(params, 'simulations')).toBe(2);
    expect(activeFilterCount(params, 'agent-tools')).toBe(0);
  });

  // Fails if switching tabs drops the shared range or agents, or carries a
  // tab's own filter (Real traffic's tool) into another.
  it('carries the shared filters across tabs', () => {
    const params = new URLSearchParams({
      view: 'agent-tools',
      period: '7d',
      pair: codex.id,
      tool: 'search_docs',
    });
    expect(viewHref('effort', params)).toBe(
      `/analytics?view=effort&period=7d&pair=${codex.id}`,
    );
    expect(viewHref('simulations', params)).toBe(
      `/analytics?period=7d&pair=${codex.id}`,
    );
  });
});
