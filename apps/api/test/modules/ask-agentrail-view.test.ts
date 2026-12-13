import { describe, expect, it } from 'vitest';

import { outcomeText } from '../../src/modules/agent-tools/tool-call.js';
import { result as toolResult } from '../../src/modules/agent-tools/tool-kit.js';
import type { ConversationEvent } from '../../src/modules/ask-agentrail/repository.js';
import { viewOf } from '../../src/modules/ask-agentrail/view.js';
import { agentTools } from '../../src/modules/agent-tools/catalog.js';

const at = new Date('2026-10-28T09:00:00Z');

/** Sam's runs by status at Northwind Coffee, as a chart the chat asked for. */
const chart = {
  kind: 'bar' as const,
  title: 'Runs by how they ended',
  scope: '1–30 Sep 2026 · 236 runs',
  unit: 'count' as const,
  categories: ['Finished', "Couldn't start", 'Failed'],
  series: [{ label: 'Runs', values: [181, 49, 6] }],
};

function result(id: string, toolUseId: string, shown: boolean) {
  return {
    id,
    kind: 'tool_result',
    createdAt: at,
    payload: shown
      ? { toolUseId, ok: true, content: 'Shown.', chart }
      : { toolUseId, ok: false, content: 'Refused.' },
  } satisfies ConversationEvent;
}

describe("Ask Agentrail's browser view of a chart", () => {
  // Fails if someone draws a chart from its call in the reply again: the
  // browser reads events in pages after the last one it holds, so a page that
  // starts at the chart's result would show nothing, as happened in the live
  // run. Also fails if a chart the check refused reaches the person.
  it('shows an accepted chart from its result alone, and nothing for a refused one', () => {
    const items = viewOf(
      [
        result('01900000-0000-7000-8000-000000000002', 'toolu_refused', false),
        result('01900000-0000-7000-8000-000000000004', 'toolu_shown', true),
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(items).toEqual([
      { kind: 'chart', id: '01900000-0000-7000-8000-000000000004', chart },
    ]);
  });
});

describe("Ask Agentrail's browser view of a card", () => {
  // Fails if a card shows a list or a nested object as JSON again: the person
  // approves what they read, so every field is shown in words.
  it('shows lists one item per line and nested fields under their label', () => {
    const items = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000006',
          kind: 'approval_card',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_card',
            tool: 'readiness_update_settings',
            input: {
              enabled: true,
              intervalDays: 7,
              urls: ['https://mailer.test', 'https://mailer.test/docs'],
              content: {
                steps: [{ title: 'Send the email', cites: [] }],
                seed: null,
              },
            },
          },
        } satisfies ConversationEvent,
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(items).toEqual([
      {
        kind: 'card',
        id: '01900000-0000-7000-8000-000000000006',
        title: 'Change readiness settings',
        fields: [
          { label: 'Enabled', value: 'Yes' },
          { label: 'Interval days', value: '7' },
          {
            label: 'Urls',
            value: 'https://mailer.test\nhttps://mailer.test/docs',
          },
          {
            label: 'Content',
            value: [
              'Steps:',
              '  1. Title: Send the email',
              '    Cites: None',
              'Seed: None',
            ].join('\n'),
          },
        ],
      },
    ]);
  });
});

describe("Ask Agentrail's browser view of a new scenario's card", () => {
  // Fails if someone shows a new scenario's topic, workflow or agent models as
  // ids again, says its kind as a code, lists its empty fields or its
  // workspace, or lets held out read as a bare "Yes": in use a
  // person approved two scenarios from such a card and could not find them,
  // because held out hides a scenario from every list.
  it('names what its ids point at, says what held out does and leaves out empty fields', () => {
    const topic = '0191c373-7ba5-7ed2-b49d-5d31a393736c';
    const workflow = '01920270-96e4-76e8-a28d-23decfd06997';
    const sonnet = '01912d76-b1f4-7847-ad5c-bd7cfd34d2e1';
    const sol = '01912d78-0716-747d-b9db-06ef3bde8a15';
    const implement = '01919fcb-d193-7a4d-ac4f-f80eaa5ad536';
    const [item] = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000030',
          kind: 'approval_card',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_create',
            tool: 'simulations_create_scenario',
            input: {
              workspaceId: '0a000000-0000-7000-8000-0000000000a2',
              ask: 'Trace an agent from our docs to our MCP server.',
              kind: 'named',
              tagIds: [implement],
              browser: true,
              heldOut: true,
              persona: null,
              topicId: topic,
              productKey: 'agent-journeys',
              workflowId: workflow,
              agentModelIds: [sonnet, sol],
              competitorKey: null,
            },
            tagNames: { [implement]: 'Intent: Implement' },
            labels: {
              topicId: { [topic]: 'Agent journeys' },
              workflowId: { [workflow]: 'Trace an agent’s journey' },
              agentModelIds: {
                [sonnet]: 'claude-code · claude-sonnet-5-5',
                [sol]: 'codex · gpt-6.1-sol',
              },
              productKey: { 'agent-journeys': 'Agent journeys' },
            },
          },
        } satisfies ConversationEvent,
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(item).toEqual({
      kind: 'card',
      id: '01900000-0000-7000-8000-000000000030',
      title: 'Create a scenario',
      fields: [
        {
          label: 'Ask',
          value: 'Trace an agent from our docs to our MCP server.',
        },
        { label: 'Kind', value: 'Product named' },
        { label: 'Tags', value: 'Intent: Implement' },
        { label: 'Browser', value: 'Yes' },
        {
          label: 'Held out',
          value: 'Yes — hidden in the app and left out of scheduled runs',
        },
        { label: 'Topic', value: 'Agent journeys' },
        { label: 'Product', value: 'Agent journeys' },
        { label: 'Workflow', value: 'Trace an agent’s journey' },
        {
          label: 'Agent models',
          value: 'claude-code · claude-sonnet-5-5\ncodex · gpt-6.1-sol',
        },
      ],
    });
  });
});

describe("Ask Agentrail's browser view of a scenario edit's names", () => {
  // Fails if someone decides what changed from the names instead of the
  // values: one job is a workflow per surface, all of one title, so a move
  // from the API's workflow to the CLI's would read as nothing changed.
  it('shows a move between two workflows of one title', () => {
    const api = '01920270-96e4-76e8-a28d-23decfd06997';
    const cli = '01920270-96e4-76e8-a28d-23decfd06998';
    const [item] = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000031',
          kind: 'approval_card',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_move',
            tool: 'simulations_update_scenario',
            input: { workflowId: cli, heldOut: false },
            before: { workflowId: api, heldOut: false },
            subject: 'Send a test email with Mailer',
            labels: {
              workflowId: {
                [api]: 'Send a first email',
                [cli]: 'Send a first email',
              },
            },
          },
        } satisfies ConversationEvent,
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(item).toMatchObject({
      fields: [
        { label: 'Scenario', value: 'Send a test email with Mailer' },
        {
          label: 'Workflow',
          value: 'Send a first email',
          before: 'Send a first email',
        },
      ],
      unchanged: 1,
    });
  });

  // Fails if someone renames an id field on a card that has no name for it:
  // a topic edit would read "Topic: 0191c373-…", promising a name it lacks.
  it('keeps an id field under its own name on a card with no labels', () => {
    const topic = '0191c373-7ba5-7ed2-b49d-5d31a393736c';
    const [item] = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000032',
          kind: 'approval_card',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_topic',
            tool: 'topics_update',
            input: { topicId: topic, name: 'Email API' },
          },
        } satisfies ConversationEvent,
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(item).toMatchObject({
      fields: [
        { label: 'Topic id', value: topic },
        { label: 'Name', value: 'Email API' },
      ],
    });
  });
});

describe("Ask Agentrail's browser view of an edit card", () => {
  // Fails if someone lists every field of an edit again, or compares a
  // workflow's definition as one value: Priya should read only the one step
  // signal that changes, with its value before.
  it('lists only the parts that change, each with its value before, and counts the rest', () => {
    const step = (signal: string) => ({ title: 'Send the email', signal });
    const items = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000008',
          kind: 'approval_card',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_edit',
            tool: 'evaluations_update_workflow',
            input: {
              workflowId: '01900000-0000-7000-8000-0000000000aa',
              title: 'Send a first email',
              content: {
                steps: [
                  step('POST /domains answers 200'),
                  step('POST /emails answers 200 and returns an email id'),
                ],
              },
            },
            before: {
              title: 'Send a first email',
              content: {
                steps: [
                  step('POST /domains answers 200'),
                  step('POST /emails answers 200 or 202'),
                ],
              },
            },
          },
        } satisfies ConversationEvent,
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(items).toEqual([
      {
        kind: 'card',
        id: '01900000-0000-7000-8000-000000000008',
        title: 'Edit a workflow',
        fields: [
          {
            label: 'Content › Steps › 2 › Signal',
            value: 'POST /emails answers 200 and returns an email id',
            before: 'POST /emails answers 200 or 202',
          },
        ],
        unchanged: 4,
      },
    ]);
  });
});

describe("Ask Agentrail's browser view of an approved run-now card", () => {
  const card = {
    id: '01900000-0000-7000-8000-000000000010',
    kind: 'approval_card',
    createdAt: at,
    payload: {
      toolUseId: 'toolu_run',
      tool: 'simulations_run_scenario',
      input: {
        scenarioId: '01900000-0000-7000-8000-0000000000aa',
        agentModelId: '01900000-0000-7000-8000-0000000000cc',
      },
      spend: {
        days: 30,
        pairs: [
          {
            agent: 'codex',
            model: 'gpt-6.1-sol',
            runs: 1,
            pricedRuns: 140,
            perRunUsd: '0.190000',
          },
        ],
      },
    },
  } satisfies ConversationEvent;
  const RUN = '01900000-0000-7000-8000-0000000000dd';

  // Fails if someone joins the result to its card only within one read
  // again, or changes how the run's id is read from the handler's result as
  // it is saved: Sam's card would follow nothing after he approved it, since
  // the read after Approve brings the result without the card.
  it.each([
    {
      saved: {
        ok: true,
        content: outcomeText(
          toolResult('Started 1 run. Follow it with simulations_get_run.', {
            runs: [
              {
                id: RUN,
                agentModelId: '01900000-0000-7000-8000-0000000000cc',
                agent: 'codex',
                model: 'gpt-6.1-sol',
              },
            ],
          }),
        ),
      },
      run: { kind: 'started', id: RUN },
    },
    {
      saved: { ok: false, content: 'This scenario is held out of runs.' },
      run: { kind: 'not_run', reason: 'This scenario is held out of runs.' },
    },
  ])(
    'joins what its saved result says to the card, read on a later page: $run.kind',
    ({ saved, run }) => {
      // The browser holds the card already; the next read brings only the
      // result, so the card arrives on its own, read by its call.
      const items = viewOf(
        [
          {
            id: '01900000-0000-7000-8000-000000000012',
            kind: 'tool_result',
            createdAt: at,
            payload: { toolUseId: 'toolu_run', ...saved },
          },
        ],
        new Map(),
        [card],
        agentTools,
      );
      expect(items).toEqual([{ kind: 'card_run', cardId: card.id, run }]);
    },
  );

  // Fails if someone shows a scenario edit's tags as ids again, or stops
  // naming the ask the edit changes.
  it("names a scenario edit's ask and tags, not their ids", () => {
    const tag = '01919fcb-d193-7fd5-9bf1-c4f61b880b52';
    const [item] = viewOf(
      [
        {
          ...card,
          payload: {
            toolUseId: 'toolu_edit',
            tool: 'simulations_update_scenario',
            input: { tagIds: [tag], heldOut: false },
            before: { tagIds: [], heldOut: false },
            subject: 'Send a test email with Mailer',
            tagNames: { [tag]: 'Stage: Installation' },
          },
        },
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(item).toMatchObject({
      kind: 'card',
      fields: [
        { label: 'Scenario', value: 'Send a test email with Mailer' },
        { label: 'Tags', value: 'Stage: Installation', before: 'None' },
      ],
      unchanged: 1,
    });
  });

  // Fails if someone draws an auto-approved scenario edit from its input
  // alone again: the done item would read "Tag ids None → 01919fcb-…".
  it("names an auto-approved scenario edit's ask and tags", () => {
    const tag = '01919fcb-d193-7fd5-9bf1-c4f61b880b52';
    const [item] = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000020',
          kind: 'tool_result',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_auto',
            ok: true,
            content: 'Saved.',
            change: {
              tool: 'simulations_update_scenario',
              input: { tagIds: [tag] },
              before: { tagIds: [] },
              subject: 'Send a test email with Mailer',
              tagNames: { [tag]: 'Stage: Installation' },
            },
          },
        },
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(item).toMatchObject({
      kind: 'change',
      fields: [
        { label: 'Scenario', value: 'Send a test email with Mailer' },
        { label: 'Tags', value: 'Stage: Installation', before: 'None' },
      ],
    });
  });

  // Fails if someone lists a run-now card's input again: Sam would approve a
  // run named only by a scenario id and an agent model id. The preinstalled
  // row fails if someone drops its line: Sam would approve a run that does
  // not run as a scheduled run does, on a card that looks the same.
  it.each([
    { mcpSetting: undefined, preinstalled: [] },
    { mcpSetting: 'found', preinstalled: [] },
    {
      mcpSetting: 'preinstalled',
      preinstalled: [{ label: 'MCP server', value: 'Preinstalled' }],
    },
  ])(
    'names the scenario and agent model, not their ids (MCP setting $mcpSetting)',
    ({ mcpSetting, preinstalled }) => {
      const [item] = viewOf(
        [
          {
            ...card,
            payload: {
              ...card.payload,
              input: { ...card.payload.input, mcpSetting },
              names: {
                scenario: 'Send a test email with Mailer',
                agentModel: 'codex · gpt-6.1-sol',
              },
            },
          },
        ],
        new Map(),
        [],
        agentTools,
      );
      expect(item).toMatchObject({
        kind: 'card',
        fields: [
          { label: 'Scenario', value: 'Send a test email with Mailer' },
          { label: 'Agent model', value: 'codex · gpt-6.1-sol' },
          ...preinstalled,
        ],
      });
    },
  );

  // Fails if brand_add_competitor shows a raw competesWithEntityId UUID on an
  // Ask Agentrail approval card instead of the product or company name.
  it('names the target entity on a brand_add_competitor approval card', () => {
    const productId = '0191c373-7ba5-7ed2-b49d-5d31a393736c';
    const [item] = viewOf(
      [
        {
          id: '01900000-0000-7000-8000-000000000099',
          kind: 'approval_card',
          createdAt: at,
          payload: {
            toolUseId: 'toolu_add_comp',
            tool: 'brand_add_competitor',
            input: {
              workspaceId: '0191c373-7ba5-7ed2-b49d-5d31a3937300',
              name: 'Postmark',
              domain: 'postmarkapp.test',
              competesWithEntityId: productId,
            },
            labels: {
              competesWithEntityId: { [productId]: 'Email API' },
            },
          },
        } satisfies ConversationEvent,
      ],
      new Map(),
      [],
      agentTools,
    );
    expect(item).toMatchObject({
      kind: 'card',
      title: 'Add a competitor',
      fields: [
        { label: 'Name', value: 'Postmark' },
        { label: 'Domain', value: 'postmarkapp.test' },
        { label: 'Competes with', value: 'Email API' },
      ],
    });
  });
});
