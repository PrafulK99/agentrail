import { verifySimulationRunnerStamp } from '@agentrail/simulation-tokens';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { requireStamp } from '../../access/stamp-authentication.js';
import type { SdkSetupRunner } from './runner-service.js';
import {
  sdkSetupClaimRequestSchema,
  sdkSetupClaimResponseSchema,
  sdkSetupHeartbeatSchema,
  sdkSetupRunnerReportResponseSchema,
  sdkSetupRunnerReportSchema,
  simulationLeaseResponseSchema,
} from './schema.js';

export interface SdkSetupInternalRoutesOptions {
  readonly runner: SdkSetupRunner;
  /**
   * `SDK_SETUP_RUNNER_SECRET`, shared with every setup-pool runner and with
   * no simulation runner. Never sent; only proofs of it are.
   */
  readonly runnerSecret: string;
}

/**
 * What a setup-pool runner calls:
 * ask for an attempt, say it is still working, say how it ended. A route of
 * its own, so a simulation runner never claims setup work and a setup
 * runner never claims a run.
 *
 * Every one requires a runner stamp, checked by one `onRequest` hook on this
 * plugin as the simulation routes do (`access/stamp-authentication.ts`),
 * made with the setup pool's own secret and never the simulation runners':
 * the claim hands out a clone token and a run token, and a process that
 * escaped a setup container must not reach a simulation's work, nor the
 * reverse. Where that secret is not set they are not registered at all, as
 * the readiness worker's routes are not without theirs. `runnerId` is data,
 * not authority. A lost lease is an ordinary answer, a 409 saying so.
 */
export const sdkSetupInternalRoutes: FastifyPluginAsync<
  SdkSetupInternalRoutesOptions
> = (app, { runner, runnerSecret }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  app.addHook(
    'onRequest',
    requireStamp({
      secret: runnerSecret,
      verify: verifySimulationRunnerStamp,
      refusal: 'refused a call to the internal SDK setup routes',
    }),
  );

  typed.post(
    '/internal/sdk-setup/claim',
    {
      schema: {
        body: sdkSetupClaimRequestSchema,
        response: { 200: sdkSetupClaimResponseSchema },
      },
    },
    (request) => runner.claim(request.body),
  );

  typed.post(
    '/internal/sdk-setup/heartbeat',
    {
      schema: {
        body: sdkSetupHeartbeatSchema,
        response: {
          200: simulationLeaseResponseSchema,
          409: simulationLeaseResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const lease = await runner.heartbeat(request.body);
      return reply.code(lease.kind === 'held' ? 200 : 409).send(lease);
    },
  );

  typed.post(
    '/internal/sdk-setup/report',
    {
      // The agent's report.json, up to 4 MiB of text, JSON-escaped in the
      // body; one past that is the attempt's `no_result`, not a refusal.
      bodyLimit: 16 * 1024 * 1024,
      schema: {
        body: sdkSetupRunnerReportSchema,
        response: {
          200: sdkSetupRunnerReportResponseSchema,
          409: sdkSetupRunnerReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await runner.report(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  return Promise.resolve();
};
