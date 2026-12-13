import {
  simulationProviderRefusalResponseSchema,
  simulationProviderRefusalSchema,
  simulationUsageReportResponseSchema,
  simulationUsageReportSchema,
} from '@agentrail/contracts';
import { SIMULATION_MODEL_CALL_HEADER } from '@agentrail/simulation-tokens';
import { z } from 'zod';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { requireGatewayStamp } from './gateway-authentication.js';
import type { SimulationProviderRefusalService } from './provider-refusal-service.js';
import type { SimulationUsageService } from './usage-service.js';

/**
 * The gateway reported an SDK setup attempt's call with no call id, which
 * the gateway always sends; its spend is not recorded rather than counted
 * twice on a retry.
 */
class SetupUsageWithoutCallIdError extends Error {
  override readonly name = 'SetupUsageWithoutCallIdError';

  constructor(readonly attemptId: string) {
    super(
      `Recording a call of SDK setup attempt ${attemptId} failed: the gateway sent no call id, so its spend could not be counted once`,
    );
  }
}

export interface SimulationUsageRoutesOptions {
  readonly usage: SimulationUsageService;
  readonly refusals: SimulationProviderRefusalService;
  /** Shared with the gateway, which signs run tokens' calls with it. */
  readonly runTokenSecret: string;
}

/**
 * What the credential gateway calls when a provider call ends: what it spent;
 * and when the AI model provider refuses a call: why. An attempt that does
 * not exist is an answer, 404, so the gateway does not send it again.
 */
export const simulationUsageRoutes: FastifyPluginAsync<
  SimulationUsageRoutesOptions
> = (app, { usage, refusals, runTokenSecret }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  app.addHook('onRequest', requireGatewayStamp(runTokenSecret));

  typed.post(
    '/internal/simulations/usage',
    {
      schema: {
        headers: z.object({
          [SIMULATION_MODEL_CALL_HEADER]: z.uuid().optional(),
        }),
        body: simulationUsageReportSchema,
        response: {
          200: simulationUsageReportResponseSchema,
          400: simulationUsageReportResponseSchema,
          404: simulationUsageReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await usage.record(
        request.body,
        request.headers[SIMULATION_MODEL_CALL_HEADER],
      );
      if (outcome.kind === 'call_id_missing') {
        app.reportFailure(
          new SetupUsageWithoutCallIdError(request.body.executionId),
        );
        return reply.code(400).send(outcome);
      }
      return reply.code(outcome.kind === 'recorded' ? 200 : 404).send(outcome);
    },
  );

  typed.post(
    '/internal/simulations/provider-refusals',
    {
      schema: {
        body: simulationProviderRefusalSchema,
        response: {
          200: simulationProviderRefusalResponseSchema,
          404: simulationProviderRefusalResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await refusals.record(request.body);
      return reply.code(outcome.kind === 'recorded' ? 200 : 404).send(outcome);
    },
  );

  return Promise.resolve();
};
