import {
  canonicalUuidSchema,
  scenarioListQuerySchema,
  scenarioWriteRequestSchema,
  scenarioUpdateRequestSchema,
} from '@agentrail/contracts';
import { z } from 'zod';
import {
  READ_ONLY,
  CREATES,
  OVERWRITES,
  described,
  pagingFields,
  workspaceField,
  type AgentTool,
} from './definition.js';
const scenarioField = canonicalUuidSchema.describe(
  'The scenario ID returned by simulations_list_scenarios.',
);
const writeDescriptions = {
  productKey: 'A product key from simulations_get_scenario_options.',
  workflowId:
    'The workflow ID for a job, or null for a Preference-only scenario.',
  topicId: 'A topic ID from topics_list. Every scenario has one topic.',
  kind: 'not_named, named, or head_to_head, matching the scenario wording.',
  competitorKey:
    'A competitor key for head_to_head, or null for either other kind.',
  ask: 'The exact scenario text the agent receives.',
  persona: 'An optional persona for this scenario, or null.',
  judgeInstructions:
    'Optional plain-text grading instructions for the LLM judge (evaluated additively alongside built-in judging), or null.',
  heldOut:
    'Whether to hold this scenario out: a held-out scenario is left out of scheduled runs and shown in no list in the app; only the API and agent tools read it. Leave it false unless the person asks for it.',
  surface:
    'Optional surface tag for standalone scenarios without a workflow (api, cli, mcp_server, agent_skill, web_app, etc.), or null.',
  starterMode:
    'How the run chooses its starter repository: auto (from product languages), empty (empty directory), or selected (uses starterRepositoryId).',
  starterRepositoryId:
    'Optional starter repository ID from simulations_get_scenario_options (used when starterMode is selected; pass null for an empty workspace).',
  browser:
    "Whether the run's agent gets a browser. Optional: left out on create the browser is on; left out on edit the current setting stays.",
  tagIds: 'Tag IDs from tags_list. An empty list removes all tags.',
  agentModelIds:
    'Runnable agent/model IDs from simulations_get_scenario_options. Only selected pairs run; an empty list leaves no scheduled runs.',
};
export const scenarioTools: readonly AgentTool[] = [
  {
    name: 'simulations_list_scenarios',
    title: 'List scenarios',
    description:
      "Lists the workspace scenarios in priority order, then by creation, with each current scenario text, kind, product, optional workflow, its surface (the workflow's surface, its standalone surface tag, any when standalone and untagged, or null for a workflow without a surface), browser setting, required topic, pause and holdout flags and linked tags and agent models. Facet counts cover all matching pages and omit their own filter. simulations_get_scenario reads earlier scenario versions.",
    annotations: READ_ONLY,
    role: 'member',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        q: scenarioListQuerySchema.shape.q.describe(
          'Search the current scenario text.',
        ),
        unassigned: z
          .boolean()
          .optional()
          .describe('Set true to list only standalone scenarios.'),
        workflowId: scenarioListQuerySchema.shape.workflowId.describe(
          'Only list scenarios attached to this workflow.',
        ),
        surface: scenarioListQuerySchema.shape.surface,
        status: scenarioListQuerySchema.shape.status,
        ...pagingFields,
      })
      .strict(),
    covers: ['listScenarios'],
  },
  {
    name: 'simulations_get_scenario',
    title: 'Read a scenario',
    description:
      'Returns the scenario, its pause state and its current text by default. Set view to versions for a page of immutable saved versions and personas, newest first; continue with nextCursor as cursor. Earlier runs keep the scenario version they used.',
    annotations: READ_ONLY,
    role: 'member',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        scenarioId: scenarioField,
        view: z
          .enum(['scenario', 'versions'])
          .optional()
          .describe(
            'Read the scenario and its current text, or a page of saved versions; cursor and limit apply to versions only.',
          ),
        ...pagingFields,
      })
      .strict(),
    covers: ['getScenario', 'listScenarioVersions'],
  },
  {
    name: 'simulations_get_scenario_options',
    title: 'Read scenario choices',
    description:
      'Returns products and competitors from the published Brand Vault, live workflows with readiness and reasons, and registered runnable agent models. Use these choices before creating or editing a scenario; topics_list and tags_list supply the other choices.',
    annotations: READ_ONLY,
    role: 'member',
    chat: true,
    input: z.object({ workspaceId: workspaceField }).strict(),
    covers: ['getScenarioOptions'],
  },
  {
    name: 'simulations_create_scenario',
    title: 'Create a scenario',
    description:
      'Creates a scenario and its first version, with one topic and an optional workflow. Returns the saved scenario and its current text. Use simulations_get_scenario_options for product, competitor, workflow and model choices.',
    annotations: CREATES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        ...described(scenarioWriteRequestSchema.shape, writeDescriptions),
      })
      .strict(),
    covers: ['createScenario'],
  },
  {
    name: 'simulations_update_scenario',
    title: 'Edit a scenario',
    description:
      'Saves the complete scenario definition. A changed scenario text or persona creates an immutable version. baseVersionId and baseState must match the current scenario text and all editable fields or the edit is refused. Returns the saved scenario and its current text.',
    annotations: OVERWRITES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        scenarioId: scenarioField,
        ...described(scenarioUpdateRequestSchema.shape, {
          ...writeDescriptions,
          baseVersionId:
            'The currentVersion.id read by simulations_get_scenario; stale scenario versions are refused.',
          baseState:
            'The complete editable state from the same read: productKey, workflowId, topicId, kind, competitorKey, heldOut, browser, tagIds, agentModelIds, and currentVersion.ask/persona as ask/persona. Retain this original snapshot while editing; any concurrent change is refused.',
        }),
      })
      .strict(),
    covers: ['updateScenario'],
  },
];
