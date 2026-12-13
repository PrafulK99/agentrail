import type {
  Scenario,
  ScenarioOptions,
  WorkflowSummary,
  WorkflowDetail,
  workflowOptionsSchema,
  workflowListResponseSchema,
  scenarioListResponseSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import {
  agentModels,
  ask,
  ids,
  product,
  scopeFailure,
  workflowTitle,
} from './company.js';

const workflow = {
  id: ids.workflow,
  title: workflowTitle,
  productKey: product.key,
  capabilityKey: 'repositories',
  surface: 'web_app',
  paused: false,
} as const;

export function workflows(): z.infer<typeof workflowListResponseSchema> {
  const row: WorkflowSummary = {
    ...workflow,
    currentVersion: {
      id: ids.workflowVersion,
      version: 3,
      productStart: 'test_account',
    },
    lastAttempt: { result: 'stopped', stoppedBy: scopeFailure },
    scenarioCount: 1,
    signUp: null,
  };
  return {
    items: [row],
    nextCursor: null,
    counts: {
      product: { [row.productKey]: 1 },
      surface: { [workflow.surface]: 1 },
      lastAttempt: { done: 0, located: 0, stopped: 1, not_made: 0, none: 0 },
      status: { active: 1, paused: 0 },
    },
  };
}

export function workflowOptions(): z.infer<typeof workflowOptionsSchema> {
  return {
    preparationOperations: [],
    brandVaultVersionId: ids.vault,
    products: [
      { ...product, surfaces: ['docs', 'web_app', 'api', 'mcp_server'] },
    ],
    facts: [],
  };
}

export function scenarios(): z.infer<typeof scenarioListResponseSchema> {
  const row: Scenario = {
    id: ids.scenario,
    productKey: product.key,
    workflowId: workflow.id,
    topicId: ids.topic,
    kind: 'named',
    competitorKey: null,
    heldOut: false,
    paused: false,
    surface: workflow.surface,
    starterMode: 'auto',
    starterRepositoryId: null,
    browser: true,
    tagIds: [ids.tag],
    currentVersion: {
      id: ids.scenarioVersion,
      version: 2,
      ask,
      persona: 'Platform engineer',
      judgeInstructions: null,
    },
    agentModelIds: agentModels.map(({ id }) => id),
  };
  return {
    items: [row],
    nextCursor: null,
    counts: {
      status: { active: 1, paused: 0 },
      surface: { [workflow.surface]: 1 },
    },
  };
}

export function scenarioOptions(): ScenarioOptions {
  return {
    products: [product],
    competitors: [{ key: 'alder', name: 'Alder' }],
    workflows: [
      {
        id: workflow.id,
        title: workflow.title,
        productKey: workflow.productKey,
        surface: workflow.surface,
      },
    ],
    agentModels,
  };
}

export function workflowDetail(id: string): WorkflowDetail | undefined {
  const summary = workflows().items.find((item) => item.id === id);
  if (!summary) return undefined;
  const outcome = 'The private repository appears in the Kestrel workspace.';
  return {
    ...summary,
    versions: [
      {
        id: ids.workflowVersion,
        version: 3,
        inUse: true,
        job: ask,
        outcome,
        content: {
          job: { text: ask, outcome },
          steps: [],
          results: [
            {
              key: 'connected',
              title: outcome,
              confirms: null,
              signals: [
                {
                  kind: 'judge',
                  key: 'connected',
                  templateId: 'repository_connected',
                  slot: 'outcome',
                },
              ],
            },
          ],
          claimKeys: [],
          seed: [],
        },
        brandVaultVersionId: ids.vault,
        starterRepositoryId: null,
        starterRevision: null,
        starterRepositoryName: null,
        productStart: 'test_account',
        browser: true,
      },
    ],
    scenarios: [
      {
        id: ids.scenario,
        kind: 'named',
        ask,
        persona: 'Platform engineer',
        version: 2,
        heldOut: false,
        paused: false,
      },
    ],
  };
}
