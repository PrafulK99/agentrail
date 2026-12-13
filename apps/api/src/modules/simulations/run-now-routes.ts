import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  publicErrorResponseSchema,
  simulationBulkRunHeadersSchema,
  simulationBulkRunRequestSchema,
  simulationBulkRunResponseSchema,
  simulationScenarioRunRequestSchema,
  simulationScenarioRunResponseSchema,
} from '@agentrail/contracts';
import {
  ApplicationError,
  ConflictError,
  recordNotFound,
} from '../../errors/index.js';
import { organizationContextOf } from '../../plugins/authentication.js';
import { refusalMessage } from './run-now-refusal.js';
import type {
  RunNowRefusal,
  SimulationRunNowService,
} from './run-now-service.js';
import {
  simulationWorkspaceParamsSchema,
  simulationScenarioParamsSchema,
} from './schema.js';

export interface SimulationRunNowRoutesOptions {
  readonly runNow: SimulationRunNowService;
}

/**
 * Running one scenario now, for
 * every member, as starting a readiness scan is. HTTP only.
 */
export const simulationRunNowRoutes: FastifyPluginAsync<
  SimulationRunNowRoutesOptions
> = (app, { runNow }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/v1/workspaces/:workspaceId/scenarios/:scenarioId/runs',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'runScenario',
        summary:
          "Run a scenario now: one run, on the agent model named, which must be one the scenario runs on, with the product's MCP servers found by the agent (the default) or preinstalled",
        params: simulationScenarioParamsSchema,
        body: simulationScenarioRunRequestSchema,
        response: {
          201: simulationScenarioRunResponseSchema,
          403: publicErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await runNow.launch(
        organizationContextOf(request),
        request.params.workspaceId,
        {
          scenarioId: request.params.scenarioId,
          agentModelId: request.body.agentModelId,
          mcpSetting: request.body.mcpSetting,
        },
      );
      if (outcome.kind !== 'launched') throw refusalError(outcome);
      return reply.code(201).send(outcome.value);
    },
  );

  typed.post(
    '/v1/workspaces/:workspaceId/simulations/runs/bulk',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'runScenariosBulk',
        summary: 'Run the selected scenarios once on their linked agent models',
        description:
          'Provide exactly one list, workflowIds or scenarioIds, with 1 to 100 IDs. Reuse the idempotency key with the same selection and mcpSetting to replay the original outcome.',
        params: simulationWorkspaceParamsSchema,
        headers: simulationBulkRunHeadersSchema,
        body: simulationBulkRunRequestSchema,
        response: {
          201: simulationBulkRunResponseSchema,
          403: publicErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await runNow.launchBulk(
        organizationContextOf(request),
        request.params.workspaceId,
        request.headers['idempotency-key'],
        request.body,
      );
      if (outcome.kind === 'quota_exceeded')
        throw new ExecutionQuotaExceededError(outcome);
      if (outcome.kind === 'none_runnable')
        throw new ConflictError(outcome.message);
      return reply.code(201).send(outcome.value);
    },
  );

  return Promise.resolve();
};

class ExecutionQuotaExceededError extends ApplicationError {
  readonly code = 'EXECUTION_QUOTA_EXCEEDED';
  readonly statusCode = 403;

  constructor(refusal: Extract<RunNowRefusal, { kind: 'quota_exceeded' }>) {
    super(refusalMessage(refusal));
  }
}

function refusalError(refusal: RunNowRefusal) {
  if (refusal.kind === 'quota_exceeded')
    return new ExecutionQuotaExceededError(refusal);
  if (refusal.kind === 'not_found') return recordNotFound('scenario');
  return new ConflictError(refusalMessage(refusal));
}
