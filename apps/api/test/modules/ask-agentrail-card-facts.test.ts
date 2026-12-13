import type { SimulationRunSummaryResponse } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import type { OrganizationAccessContext } from '../../src/access/access-context-service.js';
import { ConflictError } from '../../src/errors/index.js';
import type { AgentToolServices } from '../../src/modules/agent-tools/tool-kit.js';
import { createCardFacts } from '../../src/modules/ask-agentrail/card-facts.js';

const WORKSPACE = '01900000-0000-7000-8000-000000000001';
const SONNET = '01900000-0000-7000-8000-000000000011';
const GROK = '01900000-0000-7000-8000-000000000012';

const counts = (usd: string, pricedRuns: number, unpricedRuns: number) => ({
  runs: pricedRuns + unpricedRuns,
  statuses: {
    waiting: 0,
    running: 0,
    finished: pricedRuns + unpricedRuns,
    failed: 0,
    timed_out: 0,
    couldnt_start: 0,
    interrupted: 0,
    cancelled: 0,
  },
  spend: {
    usd,
    pricedRuns,
    unpricedRuns,
    tokensIn: '0',
    tokensOut: '0',
    cacheReadTokens: '0',
    cacheWriteTokens: '0',
  },
});

/**
 * Mailer's "Send a first email" run now on Claude Code or Cursor: Claude
 * Code's 96 runs in the last 30 days cost $23.04; Cursor's 40 were never priced.
 */
function services(preview: unknown): AgentToolServices {
  const summary: SimulationRunSummaryResponse = {
    ...counts('23.04', 96, 40),
    groups: [
      {
        key: SONNET,
        label: 'claude-code · claude-sonnet-5-5',
        ...counts('23.04', 96, 0),
      },
      { key: GROK, label: 'cursor · grok-5', ...counts('0', 0, 40) },
    ],
  };
  return {
    simulations: {
      runNow: { preview: () => Promise.resolve(preview) },
      summary: { summarize: () => Promise.resolve(summary) },
    },
  } as unknown as AgentToolServices;
}

describe("a run-now card's spend", () => {
  const card = (preview: unknown, agentModelId: string) =>
    createCardFacts(services(preview))(
      {} as OrganizationAccessContext,
      'simulations_run_scenario',
      {
        workspaceId: WORKSPACE,
        scenarioId: '01900000-0000-7000-8000-0000000000aa',
        agentModelId,
      },
    );

  // Fails if someone shows an unpriced agent's runs as $0, averages dollars
  // over runs that were never priced, or stops naming the scenario and agent
  // model, so the card shows bare ids.
  it.each([
    {
      agentModelId: SONNET,
      agent: 'claude-code',
      model: 'claude-sonnet-5-5',
      pricedRuns: 96,
      perRunUsd: '0.240000',
    },
    {
      agentModelId: GROK,
      agent: 'cursor',
      model: 'grok-5',
      pricedRuns: 0,
      perRunUsd: null,
    },
  ])(
    'shows one run on $agent with its measured spend over priced runs',
    async ({ agentModelId, agent, model, pricedRuns, perRunUsd }) => {
      const facts = await card(
        {
          kind: 'ready',
          ask: 'Send a test email with Mailer',
          agentModel: { agent_model_id: agentModelId, agent, model },
        },
        agentModelId,
      );
      expect(facts).toEqual({
        kind: 'facts',
        facts: {
          names: {
            scenario: 'Send a test email with Mailer',
            agentModel: `${agent} · ${model}`,
          },
          spend: {
            days: 30,
            pairs: [{ agent, model, runs: 1, pricedRuns, perRunUsd }],
          },
        },
      });
    },
  );

  // Fails if someone makes a card again when the run cannot start: Approve
  // would then launch a run whose card showed no spend.
  it('refuses, in words, a run that cannot start, so no card is made', async () => {
    expect(await card({ kind: 'not_ready' }, SONNET)).toEqual({
      kind: 'refused',
      message:
        "This scenario's workflow has no version to run, so it cannot run. It can run once the workflow has a new version.",
    });
  });
});

describe("a readiness settings card's before", () => {
  // Fails if someone keeps the stored URL's id in the before: the edit sends
  // kind and url only, so every saved URL would show as a change.
  it('compares each saved URL by its kind and address alone', async () => {
    const services = {
      readiness: {
        settings: {
          read: () =>
            Promise.resolve({
              enabled: true,
              intervalDays: 7,
              urls: [
                {
                  id: '01900000-0000-7000-8000-0000000000bb',
                  kind: 'docs',
                  url: 'https://mailer.test/docs',
                },
              ],
            }),
        },
      },
    } as unknown as AgentToolServices;
    const facts = await createCardFacts(services)(
      {} as OrganizationAccessContext,
      'readiness_update_settings',
      {
        workspaceId: WORKSPACE,
        enabled: true,
        intervalDays: 3,
        urls: [{ kind: 'docs', url: 'https://mailer.test/docs' }],
      },
    );
    expect(facts).toMatchObject({ kind: 'facts' });
    expect(facts.kind === 'facts' ? facts.facts.before : undefined).toEqual({
      enabled: true,
      intervalDays: 7,
      urls: [{ kind: 'docs', url: 'https://mailer.test/docs' }],
    });
  });
});

// Fails if someone shows a scenario edit by ids again: a card read
// "TAG IDS None → 01919fcb-…" and never said which ask it changed.
describe("a scenario edit card's names", () => {
  const topic = '01900000-0000-7000-8000-0000000000e1';
  const workflow = '01900000-0000-7000-8000-0000000000f1';
  /** Mailer's scenario choices and topics, as its pages name them. */
  const choices = {
    products: [{ key: 'mailer', name: 'Mailer' }],
    competitors: [{ key: 'postbox.test', name: 'PostBox' }],
    workflows: [
      {
        id: workflow,
        title: 'Send a first email',
        productKey: 'mailer',
        surface: 'api',
      },
    ],
    agentModels: [
      { id: SONNET, agent: 'claude-code', model: 'claude-sonnet-5-5' },
    ],
  };
  const topics = {
    names: (_context: unknown, _workspaceId: string, ids: readonly string[]) =>
      Promise.resolve(ids.includes(topic) ? { [topic]: 'Email API' } : {}),
  };

  // Fails if someone stops naming the ask an edit changes, its tags, or the
  // ids and keys it carries: the card would show bare ids again.
  it('names the ask it edits, the tags it sets and what its ids point at', async () => {
    const installation = '01900000-0000-7000-8000-0000000000d1';
    const write = {
      productKey: 'mailer',
      workflowId: null,
      topicId: topic,
      kind: 'not_named',
      competitorKey: null,
      ask: 'Send a test email with Mailer',
      persona: null,
      heldOut: false,
      agentModelIds: [],
    };
    const services = {
      topics,
      scenarios: { options: () => Promise.resolve(choices) },
      tags: {
        names: (
          _context: unknown,
          workspaceId: string,
          ids: readonly string[],
        ) =>
          Promise.resolve(
            workspaceId === WORKSPACE && ids.includes(installation)
              ? { [installation]: 'Stage: Installation' }
              : {},
          ),
      },
    } as unknown as AgentToolServices;
    const facts = await createCardFacts(services)(
      {} as OrganizationAccessContext,
      'simulations_update_scenario',
      {
        workspaceId: WORKSPACE,
        scenarioId: '01900000-0000-7000-8000-0000000000aa',
        baseVersionId: '01900000-0000-7000-8000-0000000000ab',
        baseState: { ...write, tagIds: [] },
        ...write,
        workflowId: workflow,
        agentModelIds: [SONNET],
        tagIds: [installation],
      },
    );
    expect(facts).toMatchObject({
      kind: 'facts',
      facts: {
        subject: 'Send a test email with Mailer',
        tagNames: { [installation]: 'Stage: Installation' },
        labels: {
          topicId: { [topic]: 'Email API' },
          workflowId: { [workflow]: 'Send a first email · API' },
          agentModelIds: { [SONNET]: 'claude-code · claude-sonnet-5-5' },
          productKey: { mailer: 'Mailer' },
          competitorKey: {},
        },
      },
    });
  });

  // Fails if someone lets a workspace with no published Brand Vault fail the
  // answer while the card is made: its scenario write is refused by name when
  // it runs, and until then the card shows the ids it has.
  it('makes the card with what it can name before a Brand Vault is published', async () => {
    const services = {
      topics,
      scenarios: {
        options: () =>
          Promise.reject(
            new ConflictError(
              'Publish a Brand Vault version before writing scenarios.',
            ),
          ),
      },
    } as unknown as AgentToolServices;
    const facts = await createCardFacts(services)(
      {} as OrganizationAccessContext,
      'simulations_create_scenario',
      {
        workspaceId: WORKSPACE,
        productKey: 'mailer',
        workflowId: workflow,
        topicId: topic,
        kind: 'named',
        competitorKey: null,
        ask: 'Send a test email with Mailer',
        persona: null,
        heldOut: false,
        tagIds: [],
        agentModelIds: [SONNET],
      },
    );
    expect(facts).toEqual({
      kind: 'facts',
      facts: { labels: { topicId: { [topic]: 'Email API' } } },
    });
  });
});

describe("a schedule settings card's spend", () => {
  /**
   * Mailer's schedule runs 3 scenarios on Claude Code and 2 on Cursor, with
   * the run spend of the run-now cards above.
   */
  const card = (
    saved: { samples: number; cadence: 'daily' | 'weekly' },
    input: Record<string, unknown>,
  ) => {
    const base = services(undefined);
    return createCardFacts({
      ...base,
      simulations: {
        ...base.simulations,
        settings: {
          get: () => Promise.resolve(saved),
          scheduledPairs: () =>
            Promise.resolve([
              {
                agentModelId: SONNET,
                agent: 'claude-code',
                model: 'claude-sonnet-5-5',
                scenarios: 3,
              },
              {
                agentModelId: GROK,
                agent: 'cursor',
                model: 'grok-5',
                scenarios: 2,
              },
            ]),
        },
      },
    } as unknown as AgentToolServices)(
      {} as OrganizationAccessContext,
      'simulations_update_settings',
      { workspaceId: WORKSPACE, ...input },
    );
  };

  // Fails if someone drops the spend from a samples raise again (once,
  // 2026-11-17: "SAMPLES 1 → 2" showed no spend), counts runs per scenario
  // instead of per scenario on each agent model, or prices a run with
  // anything but the measured average run now uses.
  it('shows the runs a samples raise adds each day, with measured spend', async () => {
    expect(
      await card({ samples: 1, cadence: 'daily' }, { samples: 2 }),
    ).toEqual({
      kind: 'facts',
      facts: {
        before: { samples: 1 },
        spend: {
          days: 30,
          every: 'day',
          pairs: [
            {
              agent: 'claude-code',
              model: 'claude-sonnet-5-5',
              runs: 3,
              pricedRuns: 96,
              perRunUsd: '0.240000',
            },
            {
              agent: 'cursor',
              model: 'grok-5',
              runs: 2,
              pricedRuns: 0,
              perRunUsd: null,
            },
          ],
        },
      },
    });
  });

  // Fails if someone compares a daily and a weekly schedule period for
  // period: once a week to once a day adds six runs a week, not none.
  it('reads a cadence change by the week', async () => {
    const facts = await card(
      { samples: 1, cadence: 'weekly' },
      { cadence: 'daily' },
    );
    expect(
      facts.kind === 'facts' &&
        facts.facts.spend?.pairs.map(({ runs }) => runs),
    ).toEqual([18, 12]);
    expect(facts.kind === 'facts' && facts.facts.spend?.every).toBe('week');
  });

  // Fails if someone shows spend on a change that spends less.
  it('shows no spend when the change adds no runs', async () => {
    expect(
      await card({ samples: 2, cadence: 'daily' }, { samples: 1 }),
    ).toEqual({ kind: 'facts', facts: { before: { samples: 2 } } });
  });
});
