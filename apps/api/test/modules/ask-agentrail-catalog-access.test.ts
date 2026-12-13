import { describe, expect, it } from 'vitest';

import type { OrganizationAccessContext } from '../../src/access/access-context-service.js';
import type { AgentrailDocs } from '../../src/adapters/agentrail-docs/docs-adapter.js';
import { NotFoundError } from '../../src/errors/index.js';
import { agentTools } from '../../src/modules/agent-tools/catalog.js';
import { offers } from '../../src/modules/agent-tools/mcp-server.js';
import {
  result,
  type ToolHandler,
} from '../../src/modules/agent-tools/tool-kit.js';
import {
  autoApprovable,
  createCatalogAccess,
} from '../../src/modules/ask-agentrail/catalog-access.js';
import { RESULT_TOO_LARGE } from '../../src/modules/ask-agentrail/result-size.js';

/** Sam, a Member, or Priya, an Admin, of Northwind Coffee. */
function person(role: 'admin' | 'member'): OrganizationAccessContext {
  return { role, orgId: 'org_8f2c' } as OrganizationAccessContext;
}

/** More than 20,000 tokens at four characters each. */
const LARGE = 'x'.repeat(80_004);

const docs = (page: string): AgentrailDocs => ({
  list: () => Promise.resolve({ kind: 'page', text: 'docs' }),
  read: () => Promise.resolve({ kind: 'page', text: page }),
});

describe("Ask Agentrail's catalog access", () => {
  // Fails if someone removes the size check from run_operation's catalog
  // reads or from docs_read: a month of runs would reach the model whole.
  it.each([
    {
      operation: 'a catalog read',
      input: { name: 'tags_list', input: {} },
      handlers: {
        tags_list: () => Promise.resolve(result('1 tag.', { items: [LARGE] })),
      },
      page: 'small',
    },
    {
      operation: 'docs_read',
      input: { name: 'docs_read', input: { page: '/guides/agent-readiness' } },
      handlers: {},
      page: LARGE,
    },
  ])(
    'refuses $operation too large to read',
    async ({ input, handlers, page }) => {
      const catalog = createCatalogAccess({
        tools: () => agentTools,
        handlers: () => handlers,
        cardFacts: () => () => Promise.resolve({ kind: 'facts', facts: {} }),
        docs: docs(page),
      });

      const outcome = await catalog.call(
        person('member'),
        'run_operation',
        input,
      );

      expect(outcome).toEqual({
        kind: 'result',
        ok: false,
        content: RESULT_TOO_LARGE,
      });
    },
  );

  // Fails if someone offers a tool not approved for chat, bypasses the MCP
  // server's role policy, or runs a name it did not offer.
  it('offers chat-approved tools allowed by the MCP role policy, and refuses the rest by name', async () => {
    const called: string[] = [];
    const recording: ToolHandler = () => {
      called.push('tags_create');
      return Promise.resolve(result('Created.', {}));
    };
    const catalog = createCatalogAccess({
      tools: () => agentTools,
      handlers: () => ({ tags_create: recording }),
      cardFacts: () => () => Promise.resolve({ kind: 'facts', facts: {} }),
      docs: docs('page'),
    });

    for (const role of ['member', 'admin'] as const) {
      const described = catalog.tools(person(role))[0]?.description ?? '';
      const listed = [...described.matchAll(/^- (\w+):/gm)].map(
        ([, name]) => name,
      );
      expect(listed, role).toEqual([
        ...agentTools
          .filter(
            (tool) => tool.chat && offers(tool, { role, readOnly: false }),
          )
          .map((tool) => tool.name),
        'docs_list',
        'docs_read',
      ]);
    }

    const member = await catalog.call(person('member'), 'run_operation', {
      name: 'tags_create',
      input: { name: 'Coffee' },
    });
    expect(member).toEqual({
      kind: 'result',
      ok: false,
      content: 'No operation is named tags_create.',
    });
    const approved = await catalog.runApproved(
      person('member'),
      'tags_create',
      {
        name: 'Coffee',
      },
    );
    expect(approved.content).toBe('No operation is named tags_create.');
    expect(called).toEqual([]);

    // An Admin's call to it is a change: a card, not a run.
    const admin = await catalog.call(person('admin'), 'run_operation', {
      name: 'tags_create',
      input: { name: 'Coffee' },
    });
    expect(admin).toEqual({
      kind: 'card',
      tool: 'tags_create',
      input: { name: 'Coffee' },
      facts: {},
    });
  });

  // Fails if someone makes a run-now card when the run cannot start, or when
  // the workspace is not the person's: Approve would then start a paid run
  // whose card showed no spend.
  it.each([
    {
      why: 'its preview refuses',
      reader: () =>
        Promise.resolve({
          kind: 'refused' as const,
          message: 'This scenario is held out of runs.',
        }),
      content: 'This scenario is held out of runs.',
    },
    {
      why: "its workspace is not the person's",
      reader: () =>
        Promise.reject(new NotFoundError('This workspace does not exist.')),
      content: 'This workspace does not exist.',
    },
  ])(
    'answers a run now with no card when $why',
    async ({ reader, content }) => {
      const catalog = createCatalogAccess({
        tools: () => agentTools,
        handlers: () => ({}),
        cardFacts: () => reader,
        docs: docs('page'),
      });
      const outcome = await catalog.call(person('member'), 'run_operation', {
        name: 'simulations_run_scenario',
        input: {
          scenarioId: '01900000-0000-7000-8000-0000000000aa',
          agentModelId: CODEX,
        },
      });
      expect(outcome).toEqual({ kind: 'result', ok: false, content });
    },
  );

  // Fails if someone goes back to reading which changes skip the card from
  // the tools' annotations: the schedule settings and new scenarios, which
  // commit future runs, would run with no card.
  it('lets auto-approve skip the card only for the named list', () => {
    const changes = agentTools.filter(
      (tool) => tool.chat && !tool.annotations.readOnlyHint,
    );
    const skipping = changes
      .filter((tool) =>
        autoApprovable(
          tool.name,
          tool.name === 'simulations_update_scenario' ? scenarioEdit({}) : {},
        ),
      )
      .map((tool) => tool.name)
      .sort();
    expect(skipping).toEqual([
      'readiness_create_fix_prompt',
      'simulations_update_scenario',
      'tags_create',
      'tags_update',
      'topics_create',
      'topics_update',
    ]);
  });

  // Fails if someone drops a part of the spend check on scenario edits: a
  // planted line in a log could add an agent model, put a held-out scenario
  // back or give it a workflow with no card.
  it.each([
    {
      edit: 'rewrites the ask',
      change: { ask: 'Send from a verified domain' },
      skips: true,
    },
    {
      edit: 'removes an agent model',
      change: { agentModelIds: [CODEX] },
      skips: true,
    },
    { edit: 'holds the scenario out', change: { heldOut: true }, skips: true },
    {
      edit: 'adds an agent model',
      change: { agentModelIds: [CODEX, CLAUDE, CURSOR] },
      skips: false,
    },
    {
      edit: 'puts a held-out scenario back',
      base: { heldOut: true },
      change: { heldOut: false },
      skips: false,
    },
    {
      edit: 'changes its workflow',
      change: { workflowId: WORKFLOW_B },
      skips: false,
    },
    {
      edit: 'removes its workflow',
      change: { workflowId: null },
      skips: false,
    },
  ])(
    'a scenario edit that $edit skips the card: $skips',
    ({ base = {}, change, skips }) => {
      expect(
        autoApprovable(
          'simulations_update_scenario',
          scenarioEdit(change, base),
        ),
      ).toBe(skips);
    },
  );
});

const CODEX = '01900000-0000-7000-8000-000000000021';
const CLAUDE = '01900000-0000-7000-8000-000000000022';
const CURSOR = '01900000-0000-7000-8000-000000000023';
const WORKFLOW_A = '01900000-0000-7000-8000-000000000031';
const WORKFLOW_B = '01900000-0000-7000-8000-000000000032';

/** Mailer's "Send a first email" on Codex and Claude Code, edited. */
function scenarioEdit(
  change: Record<string, unknown>,
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  const stored = {
    productKey: 'mailer',
    workflowId: WORKFLOW_A,
    topicId: '01900000-0000-7000-8000-000000000041',
    kind: 'named',
    competitorKey: null,
    ask: 'Send a test email with Mailer',
    persona: null,
    heldOut: false,
    tagIds: [],
    agentModelIds: [CODEX, CLAUDE],
    ...base,
  };
  return {
    scenarioId: '01900000-0000-7000-8000-0000000000aa',
    baseVersionId: '01900000-0000-7000-8000-0000000000ab',
    baseState: stored,
    ...stored,
    ...change,
  };
}

describe('money the chat reads from an operation', () => {
  // Fails if someone reads results to the model without the written amounts:
  // it then writes the raw decimal ("$0.4499976").
  it('carries each amount’s written form', async () => {
    const catalog = createCatalogAccess({
      tools: () => agentTools,
      handlers: () => ({
        simulations_summarize_runs: () =>
          Promise.resolve(
            result('96 simulation runs.', {
              spend: { usd: '0.4499976', pricedRuns: 1 },
            }),
          ),
      }),
      cardFacts: () => () => Promise.resolve({ kind: 'facts', facts: {} }),
      docs: docs('docs'),
    });

    const outcome = await catalog.call(person('member'), 'run_operation', {
      name: 'simulations_summarize_runs',
      input: {},
    });

    expect(outcome).toMatchObject({ kind: 'result', ok: true });
    expect(outcome.kind === 'result' && outcome.content).toContain(
      '"usd":"0.4499976","usdShown":"$0.45"',
    );
  });
});
