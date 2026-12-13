import type { GetStartedChecklist, GetStartedStep } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';
import { routes } from '../../lib/routes';
import { checklistView, selectedStep, stepDestination } from './model';

const step = (
  id: GetStartedStep['id'],
  state: GetStartedStep['state'],
  applies: GetStartedStep['applies'] = 'yes',
  reason: GetStartedStep['reason'] = null,
): GetStartedStep => ({ id, applies, state, reason });

// A workspace part way through: research done, its edge silent, its MCP
// server not listed, and its servers' step still waiting on research.
const checklist: GetStartedChecklist = {
  closed: false,
  steps: [
    step('research', 'done'),
    step('every_request', 'waiting'),
    step('servers', 'to_do', 'waiting_on_research'),
    step('mcp_calls', 'to_do', 'no', 'no_mcp_server'),
    step('github', 'attention', 'yes', 'github_paused'),
    step('own_agent', 'to_do'),
  ],
};

describe('the Get started checklist view', () => {
  it('counts only the steps that apply', () => {
    // Fails if someone counts Not needed or waiting-on-research steps.
    const view = checklistView(checklist, 'admin');
    expect([view.done, view.total, view.attention]).toEqual([1, 4, 1]);
    expect(view.pendingResearch.map((row) => row.id)).toEqual(['servers']);
    expect(view.notNeeded.map((row) => row.id)).toEqual(['mcp_calls']);
  });

  it('leaves the sidebar section once every step that applies is done', () => {
    // Fails if someone keeps the section after the last step completes.
    expect(checklistView(checklist, 'admin').visible).toBe(true);
    const finished: GetStartedChecklist = {
      closed: false,
      steps: checklist.steps.map((row) =>
        row.applies === 'yes' ? { ...row, state: 'done', reason: null } : row,
      ),
    };
    expect(checklistView(finished, 'admin').visible).toBe(false);
  });

  it('keeps the sidebar section while a step that applies is not done', () => {
    // Fails if a close removes an unfinished checklist.
    expect(checklistView({ ...checklist, closed: true }, 'admin').visible).toBe(
      true,
    );
  });

  it("gives a Member an Admin's step to read, and their own to act on", () => {
    // Fails if someone decides the action by the step without the role.
    const actions = (role: 'admin' | 'member') =>
      Object.fromEntries(
        checklistView(checklist, role).applying.map((row) => [
          row.id,
          row.action,
        ]),
      );
    expect(actions('member')).toMatchObject({
      every_request: 'admin_sets_up',
      own_agent: 'open',
    });
    expect(actions('admin')).toMatchObject({ every_request: 'open' });
  });

  it("opens the step's own page, or none when this person has no page for it", () => {
    // Fails if a sidebar row sends an open step to Getting started, or sends
    // a Member to a page only an Admin can change.
    const admin = checklistView(checklist, 'admin');
    const href = (role: 'admin' | 'member', id: string) => {
      const view =
        role === 'admin' ? admin : checklistView(checklist, 'member');
      const row = view.steps.find((step) => step.id === id);
      if (row === undefined) throw new Error(`missing ${id}`);
      return stepDestination(row, role);
    };
    expect(href('admin', 'github')).toBe(routes.integrations);
    expect(href('admin', 'every_request')).toBe(routes.sources);
    expect(href('admin', 'own_agent')).toBe(routes.agents);
    expect(href('admin', 'research')).toBe(routes.brandVault);
    expect(href('admin', 'mcp_calls')).toBe(routes.brandVault);
    expect(href('admin', 'servers')).toBeNull();
    expect(href('member', 'every_request')).toBeNull();
    expect(href('member', 'mcp_calls')).toBeNull();
    expect(href('member', 'own_agent')).toBe(routes.agents);
  });

  it('selects the step the address names, else the first one not done', () => {
    // Fails if someone selects the first step whatever its state.
    const view = checklistView(checklist, 'admin');
    expect(selectedStep(view, null)?.id).toBe('every_request');
    expect(selectedStep(view, 'own_agent')?.id).toBe('own_agent');
    // A named step stays selected even when it does not apply.
    expect(selectedStep(view, 'mcp_calls')?.id).toBe('mcp_calls');
  });
});
