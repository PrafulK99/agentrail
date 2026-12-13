import {
  brandVaultCompetitorCreateRequestSchema,
  canonicalUuidSchema,
  simulationBulkRunHeadersSchema,
  simulationBulkRunRequestSchema,
  scenarioBulkAgentModelsRequestSchema,
  scenarioPauseRequestSchema,
  workflowPauseRequestSchema,
  feedbackReportSubmissionSchema,
  simulationScenarioRunRequestSchema,
  simulationSettingsUpdateRequestSchema,
  tagCreateRequestSchema,
  tagUpdateRequestSchema,
  topicCreateRequestSchema,
  topicUpdateRequestSchema,
  workflowContentViewSchema,
  workflowJobRequestSchema,
  workflowSurfaceRequestSchema,
  workflowUpdateRequestSchema,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  CREATES,
  LAUNCHES,
  OVERWRITES,
  OVERWRITES_AND_LAUNCHES,
  READ_ONLY,
  described,
  workspaceField,
  type AgentTool,
} from './definition.js';

/**
 * The tools that change a workspace, as the agent
 * access rules allow. Each input is its route's request contract, described for a model;
 * the handler parses those fields with the contract again.
 */

const selectionDescriptions = {
  workflowIds:
    'Select scenarios belonging to these workflow IDs. Supply these IDs or scenarioIds.',
  scenarioIds:
    'Select these scenario IDs directly. Supply these IDs or workflowIds.',
};

const simulations: AgentTool[] = [
  {
    name: 'simulations_run_scenarios_bulk',
    title: 'Run selected scenarios now',
    description:
      'Starts one run on each runnable linked agent model for each selected scenario, including paused workflows and scenarios. Returns run IDs and reasons for skipped scenarios, or a conflict with the distinct reasons if nothing can run. Reusing an idempotency key with the same selection and mcpSetting returns the original outcome.',
    annotations: LAUNCHES,
    role: 'member',
    chat: false,
    input: z.strictObject({
      workspaceId: workspaceField,
      idempotencyKey: simulationBulkRunHeadersSchema.shape[
        'idempotency-key'
      ].describe(
        'A key unique to this batch in the workspace. Reuse it with the same selection and mcpSetting to retry the request.',
      ),
      ...described(simulationBulkRunRequestSchema.shape, {
        ...selectionDescriptions,
        agentModelIds:
          'Optional list of offered agentModelIds to run every selected scenario against (overrides scenario-linked models as a scenario x model matrix).',
        mcpSetting:
          'Use found (default) to have the agent discover MCP servers, or preinstalled to put them in the agent configuration before it starts.',
      }),
    }),
    covers: ['runScenariosBulk'],
  },
  {
    name: 'simulations_set_scenario_agent_models',
    title: 'Replace scenario agent models',
    description:
      'Replaces the linked agent models for the selected visible scenarios or for the visible scenarios belonging to the selected workflows. Returns the updated scenario IDs.',
    annotations: OVERWRITES,
    role: 'member',
    chat: false,
    input: z.strictObject({
      workspaceId: workspaceField,
      ...described(scenarioBulkAgentModelsRequestSchema.shape, {
        ...selectionDescriptions,
        agentModelIds:
          'Runnable IDs from simulations_get_scenario_options. An empty array clears all selections.',
      }),
    }),
    covers: ['setScenarioAgentModels'],
  },
  {
    name: 'simulations_pause_scenarios',
    title: 'Pause or resume scenarios',
    description:
      'Pauses or resumes scheduled runs and journey-alert replays for these scenarios. Returns the IDs that changed and the IDs already in the requested state.',
    annotations: OVERWRITES,
    role: 'member',
    chat: false,
    input: z.strictObject({
      workspaceId: workspaceField,
      ...described(scenarioPauseRequestSchema.shape, {
        scenarioIds: 'Scenario IDs from simulations_list_scenarios.',
        paused:
          'True to pause scheduled runs and journey-alert replays, false to resume them when the workflow permits.',
      }),
    }),
    covers: ['pauseScenarios'],
  },
  {
    name: 'simulations_update_settings',
    title: 'Change the simulation schedule',
    description:
      "Changes the workspace's schedule settings and returns them. Pass samples, cadence, or both; a call with neither is refused.",
    annotations: OVERWRITES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        ...described(simulationSettingsUpdateRequestSchema.shape, {
          samples:
            'How many runs each scenario gets on each of its agent models in a period; 1 or more.',
          cadence:
            'daily (each UTC day) or weekly (each week from Monday 00:00 UTC).',
        }),
      })
      .strict(),
    covers: ['updateSimulationSettings'],
  },
  {
    name: 'simulations_run_scenario',
    title: 'Run a scenario now',
    description:
      "Starts exactly one run of one scenario now, on the agentModelId given, which must be one of the scenario's agentModelIds. Spends one model run. With mcpSetting preinstalled, the product's MCP servers from the Brand Vault are set up in the agent's own configuration before it starts; with found, the default and what every scheduled run does, the agent has to find and add them itself. Refused when the scenario's workflow is not ready, its starting project is still being prepared, it does not run on the agent model named or that agent model can no longer be launched, or preinstalled was asked for and the product's MCP servers cannot be preinstalled, such as none in the Brand Vault, one that signs in with OAuth, or one that needs a key the run is not given; the refusal says why. Returns the run's id, agent and model in runs; follow it with simulations_get_run. A found run counts toward the scenario's samples for the current period, so the schedule starts one fewer; a preinstalled run does not.",
    annotations: LAUNCHES,
    role: 'member',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        scenarioId: canonicalUuidSchema.describe(
          'The scenario to run, from simulations_list_scenarios.',
        ),
        ...described(simulationScenarioRunRequestSchema.shape, {
          agentModelId:
            "The agent model to run on, one of the scenario's agentModelIds.",
          mcpSetting:
            "found (the default): the agent is not given the product's MCP server and has to find and add it itself. preinstalled: the product's MCP servers are in the agent's configuration when it starts.",
        }),
      })
      .strict(),
    covers: ['runScenario'],
  },
];

const updateNote =
  'Fields you omit keep their values; the reply is the record as saved.';

const definitions: AgentTool[] = [
  {
    name: 'topics_create',
    title: 'Add a topic',
    description:
      'Adds a topic to the workspace, with its name and optional description, and returns it.',
    annotations: CREATES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        ...described(topicCreateRequestSchema.shape, {
          name: "The topic's name.",
          description: 'What the topic covers.',
        }),
      })
      .strict(),
    covers: ['createTopic'],
  },
  {
    name: 'topics_update',
    title: 'Edit a topic',
    description: `Changes the name or description of one topic. ${updateNote}`,
    annotations: OVERWRITES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        topicId: canonicalUuidSchema.describe(
          'The topic to change, from topics_list.',
        ),
        ...described(topicUpdateRequestSchema.shape, {
          name: 'A new name.',
          description: 'A new description.',
        }),
      })
      .strict(),
    covers: ['updateTopic'],
  },
  {
    name: 'tags_create',
    title: 'Add a tag',
    description:
      'Adds a tag, a label that groups work across topics, and returns it with the slug derived from its name.',
    annotations: CREATES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        ...described(tagCreateRequestSchema.shape, {
          name: "The tag's name.",
        }),
      })
      .strict(),
    covers: ['createTag'],
  },
  {
    name: 'tags_update',
    title: 'Rename a tag',
    description:
      'Renames one tag and returns it; its slug is derived again from the new name.',
    annotations: OVERWRITES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        tagId: canonicalUuidSchema.describe(
          'The tag to rename, from tags_list.',
        ),
        ...described(tagUpdateRequestSchema.shape, { name: 'The new name.' }),
      })
      .strict(),
    covers: ['updateTag'],
  },
];

const workflowField = canonicalUuidSchema.describe(
  'The workflow ID from evaluations_list_workflows.',
);
const workflowWriteDescriptions = {
  title: 'The job, as people read it in the workflows list.',
  productKey:
    'A product key from evaluations_list_workflows options. A workflow stays with its product.',
  brandVaultVersionId:
    "The Brand Vault version the definition cites, from evaluations_list_workflows options; its facts are the steps' cites.",
  content:
    "The definition: steps with their alternatives, results with their signals, claimKeys and seed. Read an existing version's content with evaluations_get_workflow for its shape.",
  starterRepositoryId:
    'A starter repository ID from simulations_list_starter_repositories, or null for an empty repository.',
  productStart:
    "How a run's agent starts with the product: none, test_account, sign_up or seeded.",
  browser: 'true when the agent gets a browser.',
};

// Workflow definitions. Adding a workflow in a sentence and regenerating one
// start an attempt of its job; an edit also overwrites. Nothing here says
// what a workflow stands on or how a check went: that stays Agentrail's.
const workflows: AgentTool[] = [
  {
    name: 'evaluations_pause_workflows',
    title: 'Pause or resume workflows',
    description:
      'Pauses or resumes scheduled runs and journey-alert replays for these workflows. Returns the IDs that changed and the IDs already in the requested state. A scenario with its own pause stays paused when its workflow resumes.',
    annotations: OVERWRITES,
    role: 'member',
    chat: false,
    input: z.strictObject({
      workspaceId: workspaceField,
      ...described(workflowPauseRequestSchema.shape, {
        workflowIds: 'Workflow IDs from evaluations_list_workflows.',
        paused:
          'True to pause scheduled runs and journey-alert replays, false to resume them.',
      }),
    }),
    covers: ['pauseWorkflows'],
  },
  {
    name: 'evaluations_create_workflow',
    title: 'Add a workflow',
    description:
      'Adds a job, said in one sentence in the person\'s own words ("export the list of bounced emails"): one workflow on each surface the job is tried on. Agentrail writes its goal at once and asks for the job to be tried on each surface; each workflow\'s steps are written from what its attempt recorded. Never write steps yourself. Without surfaces, every surface the product has in its Brand Vault. A surface where the job already has a workflow returns that one (added: false). Returns each workflow as evaluations_get_workflow does.',
    annotations: LAUNCHES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        ...described(workflowJobRequestSchema.shape, {
          job: "The job in the person's own words, one sentence.",
          title:
            'Optional explicit workflow title; defaults to the goal writer or job text.',
          outcome:
            'Optional explicit outcome description; when supplied, skips goal writing and creates the workflow immediately.',
          productKey:
            'A product key from evaluations_list_workflows options; chosen from the job when there are several and none is given.',
          starterRepositoryId:
            'Optional starter repository ID, or null for an empty workspace.',
          surfaces:
            'The surfaces to try the job on (api, cli, mcp_server, agent_skill, web_app, etc.); defaults to every surface the product has in its Brand Vault.',
        }),
      })
      .strict(),
    covers: ['addWorkflowJob', 'createWorkflow'],
  },
  {
    name: 'evaluations_update_workflow',
    title: 'Edit a workflow',
    description:
      'Saves a new immutable definition of a workflow. Send the complete definition. baseVersionId must be the version in use read with evaluations_get_workflow, or the edit is refused. Past runs keep the definition they used.',
    annotations: OVERWRITES_AND_LAUNCHES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        workflowId: workflowField,
        ...described(
          // An agent sends back the content it read: the view's shape.
          {
            ...workflowUpdateRequestSchema.shape,
            content: workflowContentViewSchema,
          },
          {
            ...workflowWriteDescriptions,
            baseVersionId:
              'The id of the version in use, from evaluations_get_workflow; another is refused.',
          },
        ),
      })
      .strict(),
    covers: ['updateWorkflow'],
  },
  {
    name: 'evaluations_regenerate_workflow',
    title: 'Try a workflow’s job again',
    description:
      "Asks Agentrail to try the workflow's job again on its surface; a new definition is written when that attempt finds more than the workflow has. A workflow from before workflows had a surface is drafted again from the Brand Vault instead. Returns requested: true at once. A definition a person wrote stays in use and nothing is written beside it; otherwise a ready definition stays in use until a new one passes, and with none ready a new one is used as soon as it is written. A workflow that names no job is refused: edit it with evaluations_update_workflow.",
    annotations: LAUNCHES,
    role: 'admin',
    chat: true,
    input: z
      .object({ workspaceId: workspaceField, workflowId: workflowField })
      .strict(),
    covers: ['regenerateWorkflow'],
  },
  {
    name: 'evaluations_change_workflow_surface',
    title: 'Move a workflow to another surface',
    description:
      "Moves a workflow's job to another surface of its product (api, cli, mcp_server or web_app, as the product has in its Brand Vault), and asks Agentrail to try the job there. Its steps were the old surface's, so the workflow keeps only its goal until that attempt writes new ones; its last attempt is the newest one on the new surface (null when there is none). Getting started cannot be moved. Agentrail will not add the job back on the old surface. Refused when the job already has a workflow on that surface (use that one) or the workflow names no job. Returns the workflow as evaluations_get_workflow does.",
    annotations: OVERWRITES_AND_LAUNCHES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        workflowId: workflowField,
        ...described(workflowSurfaceRequestSchema.shape, {
          surface:
            "The surface to move the job to, from the product's surfaces in evaluations_list_workflows options.",
        }),
      })
      .strict(),
    covers: ['changeWorkflowSurface'],
  },
  {
    name: 'evaluations_check_workflow_readiness',
    title: 'Read a workflow’s last attempt',
    description:
      "Reads what Agentrail's last attempt at a workflow's job met: done, found where it is done, stopped by the product (with the product's sentence), or not made; null when none has a result yet. Starts nothing.",
    annotations: READ_ONLY,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        workflowId: workflowField,
        workflowVersionId: canonicalUuidSchema.describe(
          "A version's id from evaluations_get_workflow.",
        ),
      })
      .strict(),
    covers: ['checkWorkflowReadiness'],
  },
  {
    name: 'evaluations_start_submission_check',
    title: 'Check a plugin for directory submission',
    description:
      "Starts a submission check of a plugin's MCP server against its directory's (ChatGPT's or Claude's) submission rules: a runner signs in with the test account saved on Access, reads the server's tools and sign-in metadata and the pages Brand Vault names, and the rules are scored. One runs at a time per plugin: while one is queued or running, this returns that one instead (alreadyRunning: true). Returns the check as evaluations_get_submission_check does; read it again with its id until state is finished or could_not_run. Refused when the plugin has no deployment or chosen MCP server, or its server is at localhost or a private address. It submits nothing to a directory.",
    annotations: LAUNCHES,
    role: 'member',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        pluginId: canonicalUuidSchema.describe(
          'A plugin ID from evaluations_list_plugins.',
        ),
      })
      .strict(),
    covers: ['requestPluginInspection'],
  },
];

const report = feedbackReportSubmissionSchema.shape;

// Agentrail's own feedback: a report
// about Agentrail itself, sent into Agentrail's own project. The input is the
// report contract's, less what the handler sets.
const feedback: AgentTool[] = [
  {
    name: 'feedback_report_problem',
    title: 'Tell the Agentrail team about a problem',
    description:
      'Sends the Agentrail team a report about a problem with Agentrail itself: a tool that failed or behaved unexpectedly, or something you needed that Agentrail could not do. It is optional, once per task: describe the task in general terms, without credentials or private conversations. Nothing further is needed after it is sent. It goes to Agentrail, not to this organization, whose audit log records that you sent one; each person may send 30 a minute. Where this server has no project for it, the tool says so.',
    annotations: CREATES,
    role: 'member',
    chat: true,
    input: z
      .object(
        described(
          {
            observation: report.observation,
            goal: report.goal,
            outcome: report.outcome,
            category: report.category,
            reference: report.reference,
            requestReference: report.requestReference,
            agent: report.agent,
          },
          {
            observation:
              'What you tried, what happened, and what was confusing or missing.',
            goal: 'What you were trying to do, in general terms.',
            outcome: 'How the task ended: succeeded, friction or blocked.',
            category:
              'documentation, missing_capability, error, confusing_output, access or other.',
            reference: 'The Agentrail tool or command involved.',
            requestReference:
              'The request or trace ID of the call that failed, when an error gave one.',
            agent:
              'Your own description of yourself, such as your name and model.',
          },
        ),
      )
      .strict(),
    covers: ['submitFeedbackReport'],
  },
];

const brand: AgentTool[] = [
  {
    name: 'brand_add_competitor',
    title: 'Add a competitor',
    description:
      "Adds a competitor to the workspace's Brand Vault with its name and website domain, linked to the workspace's company or a specific product line, and publishes the updated Brand Vault snapshot without starting a full research run. A scheme, path and leading www are dropped from domain. Refused when an active competitor already uses that website. Call brand_get_vault first if you want to link it to a specific product entity ID.",
    annotations: CREATES,
    role: 'admin',
    chat: true,
    input: z
      .object({
        workspaceId: workspaceField,
        ...described(brandVaultCompetitorCreateRequestSchema.shape, {
          name: "The competitor's name, such as Dockyard.",
          domain:
            "The competitor's website, as a domain or URL (for example dockyard.example).",
          competesWithEntityId:
            "Optional company or product entity ID from brand_get_vault. Omit to link to the workspace's company.",
          why: 'Optional short note on why it competes.',
        }),
      })
      .strict(),
    covers: ['createBrandVaultCompetitor'],
  },
];

export const writeTools: readonly AgentTool[] = [
  ...simulations,
  ...definitions,
  ...workflows,
  ...brand,
  ...feedback,
];
