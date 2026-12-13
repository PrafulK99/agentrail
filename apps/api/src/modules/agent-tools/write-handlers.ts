import {
  brandVaultCompetitorCreateRequestSchema,
  simulationBulkRunRequestSchema,
  scenarioBulkAgentModelsRequestSchema,
  scenarioPauseRequestSchema,
  workflowPauseRequestSchema,
  simulationScenarioRunRequestSchema,
  simulationSettingsUpdateRequestSchema,
  tagCreateRequestSchema,
  tagUpdateRequestSchema,
  topicCreateRequestSchema,
  topicUpdateRequestSchema,
  workflowUpdateRequestSchema,
  workflowJobRequestSchema,
  workflowSurfaceRequestSchema,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { ValidationError } from '../../errors/index.js';
import { runNowRefusalMessage } from '../simulations/index.js';
import {
  error,
  required,
  result,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
} from './tool-kit.js';

/**
 * A write's fields, parsed with its route's request contract. The tool's own
 * input schema checks each field; the contract adds its rules across fields,
 * such as "at least one field to change", and a refusal names them.
 */
export function bodyOf<Schema extends z.ZodObject>(
  schema: Schema,
  input: Record<string, unknown>,
): z.output<Schema> {
  const fields = Object.fromEntries(
    Object.keys(schema.shape).flatMap((key) =>
      input[key] === undefined ? [] : [[key, input[key]] as const],
    ),
  );
  const parsed = schema.safeParse(fields);
  if (!parsed.success) {
    const message = z.prettifyError(parsed.error);
    throw new ValidationError(message);
  }
  return parsed.data;
}

/** The Admin context a route's guard would have produced; 403 otherwise. */
export function adminOf(context: OrganizationAccessContext) {
  return accessContextService.requireAdmin(context);
}

/** The tools that change a workspace, through the services the routes call. */
export function createWriteToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);

  return {
    async simulations_update_settings(context, input) {
      const settings = await services.simulations.settings.update(
        adminOf(context),
        await workspaceOf(context, input),
        bodyOf(simulationSettingsUpdateRequestSchema, input),
      );
      return result('Saved the simulation schedule settings.', settings);
    },
    async simulations_run_scenarios_bulk(context, input) {
      const outcome = await services.simulations.runNow.launchBulk(
        context,
        await workspaceOf(context, input),
        required(input, 'idempotencyKey'),
        bodyOf(simulationBulkRunRequestSchema, input),
      );
      if (outcome.kind === 'quota_exceeded')
        return error(runNowRefusalMessage(outcome));
      if (outcome.kind === 'none_runnable') return error(outcome.message);
      return result(
        'Bulk run submitted. Follow the run IDs with simulations_get_run.',
        outcome.value,
      );
    },
    async simulations_set_scenario_agent_models(context, input) {
      return result(
        'Saved the scenario agent model selection.',
        await services.scenarios.setAgentModels(
          context,
          await workspaceOf(context, input),
          bodyOf(scenarioBulkAgentModelsRequestSchema, input),
        ),
      );
    },
    async simulations_pause_scenarios(context, input) {
      return result(
        'Saved the scenario pause state.',
        await services.scenarios.pause(
          context,
          await workspaceOf(context, input),
          bodyOf(scenarioPauseRequestSchema, input),
        ),
      );
    },
    async evaluations_pause_workflows(context, input) {
      return result(
        'Saved the workflow pause state.',
        await services.workflows.pause(
          context,
          await workspaceOf(context, input),
          bodyOf(workflowPauseRequestSchema, input),
        ),
      );
    },
    async simulations_run_scenario(context, input) {
      const outcome = await services.simulations.runNow.launch(
        context,
        await workspaceOf(context, input),
        {
          scenarioId: required(input, 'scenarioId'),
          ...bodyOf(simulationScenarioRunRequestSchema, input),
        },
      );
      if (outcome.kind !== 'launched')
        return error(runNowRefusalMessage(outcome));
      return result(
        'Started 1 run. Follow it with simulations_get_run.',
        outcome.value,
      );
    },
    async topics_create(context, input) {
      const topic = await services.topics.create(
        adminOf(context),
        await workspaceOf(context, input),
        bodyOf(topicCreateRequestSchema, input),
      );
      return result(`Added topic ${topic.id}.`, topic);
    },
    async topics_update(context, input) {
      const topic = await services.topics.update(
        adminOf(context),
        {
          workspaceId: await workspaceOf(context, input),
          topicId: required(input, 'topicId'),
        },
        bodyOf(topicUpdateRequestSchema, input),
      );
      return result(`Saved topic ${topic.id}.`, topic);
    },
    async tags_create(context, input) {
      const tag = await services.tags.create(
        adminOf(context),
        await workspaceOf(context, input),
        bodyOf(tagCreateRequestSchema, input),
      );
      return result(`Added tag ${tag.id}.`, tag);
    },
    async tags_update(context, input) {
      const tag = await services.tags.update(
        adminOf(context),
        {
          workspaceId: await workspaceOf(context, input),
          tagId: required(input, 'tagId'),
        },
        bodyOf(tagUpdateRequestSchema, input),
      );
      return result(`Renamed tag ${tag.id}.`, tag);
    },
    async evaluations_create_workflow(context, input) {
      const { items } = await services.workflows.addJob(
        adminOf(context),
        await workspaceOf(context, input),
        bodyOf(workflowJobRequestSchema, input),
      );
      const added = items.filter((item) => item.added).length;
      return result(
        added === items.length
          ? `Added ${added} workflow${added === 1 ? '' : 's'} as goals, one per surface. Steps are written once Agentrail has tried the job on each.`
          : `Added ${added} of ${items.length}; the job already had a workflow on the others, returned as they are.`,
        { items },
        true,
      );
    },
    async evaluations_change_workflow_surface(context, input) {
      const workflow = await services.workflows.changeSurface(
        adminOf(context),
        {
          workspaceId: await workspaceOf(context, input),
          workflowId: required(input, 'workflowId'),
        },
        bodyOf(workflowSurfaceRequestSchema, input),
      );
      return result(
        `Moved the workflow to ${workflow.surface ?? 'its surface'}. Agentrail is trying the job there; its steps are written from that attempt.`,
        workflow,
        true,
      );
    },
    async evaluations_update_workflow(context, input) {
      const workflow = await services.workflows.update(
        adminOf(context),
        {
          workspaceId: await workspaceOf(context, input),
          workflowId: required(input, 'workflowId'),
        },
        bodyOf(workflowUpdateRequestSchema, input),
      );
      return result('Saved a new definition.', workflow, true);
    },
    async evaluations_regenerate_workflow(context, input) {
      return result(
        "Asked for the workflow's job to be tried again; a new definition is written if the attempt finds more than the workflow has.",
        await services.workflows.regenerate(adminOf(context), {
          workspaceId: await workspaceOf(context, input),
          workflowId: required(input, 'workflowId'),
        }),
      );
    },
    async evaluations_start_submission_check(context, input) {
      const outcome = await services.inspections.request(context, {
        workspaceId: await workspaceOf(context, input),
        pluginId: required(input, 'pluginId'),
      });
      const alreadyRunning = outcome.kind === 'already_running';
      return result(
        alreadyRunning
          ? 'A submission check of this plugin is already queued or running; this is that one.'
          : 'Queued a submission check; read it with evaluations_get_submission_check.',
        { ...outcome.inspection, alreadyRunning },
      );
    },
    async brand_add_competitor(context, input) {
      const competitor = await services.brandVaults.addCompetitor(
        adminOf(context),
        await workspaceOf(context, input),
        bodyOf(brandVaultCompetitorCreateRequestSchema, input),
      );
      return result(
        `Added competitor ${competitor.name} (${competitor.domain}).`,
        competitor,
      );
    },
    async evaluations_check_workflow_readiness(context, input) {
      const read = await services.workflows.readiness(adminOf(context), {
        workspaceId: await workspaceOf(context, input),
        workflowId: required(input, 'workflowId'),
        workflowVersionId: required(input, 'workflowVersionId'),
      });
      return result(lastAttemptSentence(read.lastAttempt), read);
    },
  };
}

/** What a workflow's last attempt met, in words. */
function lastAttemptSentence(
  last: { readonly result: string; readonly stoppedBy: string | null } | null,
): string {
  if (last === null) return 'No attempt at this job has a result yet.';
  switch (last.result) {
    case 'done':
      return 'Its last attempt did the job.';
    case 'located':
      return 'Its last attempt found where the job is done.';
    case 'stopped':
      return last.stoppedBy === null
        ? 'Its last attempt was stopped by the product.'
        : `Its last attempt was stopped by the product: ${last.stoppedBy}`;
    default:
      return 'Its last attempt could not be made on this surface.';
  }
}
