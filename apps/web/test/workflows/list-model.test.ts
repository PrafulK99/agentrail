import { describe, expect, it } from 'vitest';
import type {
  WorkflowContentView,
  WorkflowSummary,
} from '@agentrail/contracts';
import {
  groupBySurface,
  pageOf,
  runningScenarioCounts,
  scheduledScenarios,
  titleDistinctions,
  withStepTitle,
} from '../../features/workflows/list-model';

function workflow(
  productKey: string,
  surface: WorkflowSummary['surface'] = 'api',
): WorkflowSummary {
  return {
    id: `${productKey}-${String(surface)}`,
    title: `Send with ${productKey}`,
    productKey,
    capabilityKey: null,
    surface,
    currentVersion: { id: 'version', version: 1, productStart: 'none' },
    lastAttempt: null,
    paused: false,
    scenarioCount: 1,
    signUp: null,
  };
}

describe('workflow list grouping', () => {
  // Fails if someone orders the groups by arrival, or loses a workflow from
  // before workflows had a surface.
  it('groups by surface in the page’s fixed order, with no surface last', () => {
    const groups = groupBySurface([
      workflow('a', 'mcp_server'),
      workflow('b', null),
      workflow('c', 'api'),
      workflow('d', 'sign_up'),
      workflow('e', 'api'),
    ]);
    expect(
      groups.map(({ surface, items }) => [
        surface,
        items.map((w) => w.productKey),
      ]),
    ).toEqual([
      ['sign_up', ['d']],
      ['api', ['c', 'e']],
      ['mcp_server', ['a']],
      [null, ['b']],
    ]);
  });

  it('pages the filtered rows without repeating the first page', () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      workflow(`product-${String(index)}`),
    );
    const second = pageOf(many, 2, 25);
    expect(second.items).toHaveLength(5);
    expect(second.items[0]?.productKey).toBe('product-25');
    expect(second.range).toBe('26–30');
  });
});

describe('workflows that share a title', () => {
  const getStarted = (
    id: string,
    surface: WorkflowSummary['surface'],
    signUp: string,
    title = 'Get started with JobBoard',
  ): WorkflowSummary => ({
    ...workflow('jobboard', surface),
    id,
    title,
    signUp,
  });
  const name = (surface: WorkflowSummary['surface']) => String(surface);

  // Fails if someone stops telling two "Get started" rows apart: by their
  // surface when it differs, else by the sign-up each gets into.
  it('reads them apart by surface, else by sign-up, and leaves a single title alone', () => {
    expect(
      titleDistinctions(
        [
          getStarted('a', 'sign_up', 'gigs.example.com/api/members'),
          getStarted('b', 'web_app', 'console.gigs.example.com'),
          workflow('mailer'),
        ],
        name,
      ),
    ).toEqual(
      new Map([
        ['a', 'sign_up'],
        ['b', 'web_app'],
      ]),
    );
  });

  // Fails if someone groups titles by exact case, or reads the account from
  // the key, which the first-filed account's `<line>/getting-started` does
  // not name: a product with two sign-up rows.
  it('names each twin’s sign-up, titles compared ignoring case', () => {
    expect(
      titleDistinctions(
        [
          getStarted(
            'a',
            'sign_up',
            'gigs.example.com/api/members',
            'Get Started with JobBoard',
          ),
          getStarted('b', 'sign_up', 'gigs.example.com/docs/getting-started'),
        ],
        name,
      ),
    ).toEqual(
      new Map([
        ['a', 'gigs.example.com/api/members'],
        ['b', 'gigs.example.com/docs/getting-started'],
      ]),
    );
  });
});

describe('running scenarios', () => {
  // Fails if someone counts held-out scenarios, or scenarios with no workflow,
  // in a workflow's number (decided: held-out ones are not shown).
  it('counts each workflow’s running scenarios only, and none for one whose scenarios are all held out', () => {
    expect(
      runningScenarioCounts([
        { workflowId: 'a', heldOut: false },
        { workflowId: 'a', heldOut: true },
        { workflowId: 'b', heldOut: true },
        { workflowId: null, heldOut: false },
      ]),
    ).toEqual(new Map([['a', 1]]));
  });

  // Fails if Run settings goes back to estimating from held-out, paused, or
  // paused-workflow scenarios that scheduled runs never pick up.
  it('leaves held-out, paused and paused-workflow scenarios out of the scheduled ones', () => {
    expect(
      scheduledScenarios(
        [
          { id: 'runs', workflowId: 'a', heldOut: false, paused: false },
          { id: 'held', workflowId: 'a', heldOut: true, paused: false },
          { id: 'paused', workflowId: 'a', heldOut: false, paused: true },
          { id: 'in-paused', workflowId: 'b', heldOut: false, paused: false },
          { id: 'alone', workflowId: null, heldOut: false, paused: false },
        ],
        new Set(['b']),
      ).map(({ id }) => id),
    ).toEqual(['runs', 'alone']);
  });
});

describe('definition step edits', () => {
  it('keeps a step’s facts when only its title changes', () => {
    const content: WorkflowContentView = {
      job: null,
      steps: [
        {
          key: 'connect',
          title: 'Connect',
          cites: ['11111111-1111-4111-8111-111111111111'],
          alternatives: [
            {
              key: 'api',
              surface: 'api',
              match: {
                kind: 'request',
                method: 'POST',
                host: 'api.example.com',
                path: '/v2/repositories',
              },
            },
          ],
        },
      ],
      results: [],
      claimKeys: [],
      seed: [],
    };
    const next = withStepTitle(content, 'connect', 'Connect the repository');
    expect(next.steps[0]).toEqual({
      ...content.steps[0],
      title: 'Connect the repository',
    });
  });
});
