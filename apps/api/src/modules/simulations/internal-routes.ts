import {
  SIMULATION_INSPECTION_HEADER,
  simulationInspectionHeartbeatSchema,
  simulationInspectionReportResponseSchema,
  simulationInspectionReportSchema,
  simulationPersonaPageAnswerSchema,
  simulationPersonaPageSchema,
  simulationClaimRequestSchema,
  simulationClaimResponseSchema,
  simulationHeartbeatSchema,
  simulationLeaseResponseSchema,
  simulationPreparationHeartbeatSchema,
  simulationPreparationReportResponseSchema,
  simulationPreparationReportSchema,
  simulationPreparationResolvedResponseSchema,
  simulationPreparationResolvedSchema,
  simulationProbeHeartbeatSchema,
  simulationProbeReportResponseSchema,
  simulationProbeReportSchema,
  simulationReportSchema,
  simulationReportResponseSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { verifySimulationRunnerStamp } from '@agentrail/simulation-tokens';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { ConnectorInspectionRunnerService } from '../connector-inspections/index.js';
import {
  SimulationPersonaUnavailableError,
  TerminalThirdPartyError,
} from '../../errors/index.js';

import { claimRunnerWork } from './claim-service.js';
import type { SimulationExecutionService } from './execution-service.js';
import { requireStamp } from '../../access/stamp-authentication.js';
import type { SimulationPreparationService } from './preparation-service.js';
import type { SimulationProbeService } from './probe-service.js';

export interface SimulationInternalRoutesOptions {
  readonly execution: SimulationExecutionService;
  readonly preparation: SimulationPreparationService;
  readonly probe: SimulationProbeService;
  readonly inspection: ConnectorInspectionRunnerService;
  /** Shared with every runner host. Never sent; only proofs of it are. */
  readonly runnerSecret: string;
  /** The persona route's deadline, for an inspection's page question. */
  readonly personaDeadlineMs: number;
}

/**
 * What a runner host calls: ask for work, say you are still working, say how
 * it ended -- for a run, and for a preparation, which builds a repository's
 * prepared image, and for an install probe, which reads a CLI release's
 * help. A preparation also says which commit its ref resolved to
 * before it builds anything.
 *
 * **Every one of them requires a runner stamp**, checked by one `onRequest`
 * hook on this plugin rather than route by route, so a fourth route cannot
 * arrive unauthenticated by being forgotten, and so that nobody's body is
 * read before they have said who they are. What the stamp proves, and what it does
 * not, is in `access/stamp-authentication.ts`. They hand out a customer's prompt
 * text and a run token that can spend at a provider, which is why.
 *
 * **`runnerId` is data, not authority.** It is recorded on the execution so an
 * operator can see which host ran what; it proves nothing and is never checked
 * against anything. What protects a run from a stale holder is the execution
 * id it was given and the run still pointing at it.
 *
 * A lost lease is an ordinary answer rather than an error: a 409 with a body
 * saying so. The runner stops that container and moves on, which is the whole
 * point of telling it.
 */
export const simulationInternalRoutes: FastifyPluginAsync<
  SimulationInternalRoutesOptions
> = (
  app,
  {
    execution,
    preparation,
    probe,
    inspection,
    runnerSecret,
    personaDeadlineMs,
  },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  app.addHook(
    'onRequest',
    requireStamp({
      secret: runnerSecret,
      verify: verifySimulationRunnerStamp,
      refusal: 'refused a call to the internal simulation routes',
    }),
  );

  typed.post(
    '/internal/simulations/claim',
    {
      schema: {
        body: simulationClaimRequestSchema,
        response: { 200: simulationClaimResponseSchema },
      },
    },
    (request) =>
      claimRunnerWork(
        { execution, preparation, probe, inspection },
        request.body,
      ),
  );

  typed.post(
    '/internal/simulations/heartbeat',
    {
      schema: {
        body: simulationHeartbeatSchema,
        response: {
          200: simulationLeaseResponseSchema,
          409: simulationLeaseResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const lease = await execution.heartbeat(request.body);
      return reply.code(lease.kind === 'held' ? 200 : 409).send(lease);
    },
  );

  typed.post(
    '/internal/simulations/report',
    {
      // A run places no ceiling on what it may produce, and the report names
      // every stored file. Ten thousand session files at a kilobyte of key and
      // hash each is the shape this has to allow.
      bodyLimit: 16 * 1024 * 1024,
      schema: {
        body: simulationReportSchema,
        response: {
          200: simulationReportResponseSchema,
          409: simulationReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await execution.report(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  typed.post(
    '/internal/simulations/preparations/resolved',
    {
      schema: {
        body: simulationPreparationResolvedSchema,
        response: {
          200: simulationPreparationResolvedResponseSchema,
          409: simulationPreparationResolvedResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const answer = await preparation.resolved(request.body);
      return reply.code(answer.kind === 'lost' ? 409 : 200).send(answer);
    },
  );

  typed.post(
    '/internal/simulations/preparations/heartbeat',
    {
      schema: {
        body: simulationPreparationHeartbeatSchema,
        response: {
          200: simulationLeaseResponseSchema,
          409: simulationLeaseResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const lease = await preparation.heartbeat(request.body);
      return reply.code(lease.kind === 'held' ? 200 : 409).send(lease);
    },
  );

  typed.post(
    '/internal/simulations/preparations/report',
    {
      schema: {
        body: simulationPreparationReportSchema,
        response: {
          200: simulationPreparationReportResponseSchema,
          409: simulationPreparationReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await preparation.report(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  typed.post(
    '/internal/simulations/probes/heartbeat',
    {
      schema: {
        body: simulationProbeHeartbeatSchema,
        response: {
          200: simulationLeaseResponseSchema,
          409: simulationLeaseResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const lease = await probe.heartbeat(request.body);
      return reply.code(lease.kind === 'held' ? 200 : 409).send(lease);
    },
  );

  typed.post(
    '/internal/simulations/probes/report',
    {
      // Each subcommand's help text, whole: a CLI with a hundred subcommands
      // and a few kilobytes of help each is the shape this has to allow.
      bodyLimit: 16 * 1024 * 1024,
      schema: {
        body: simulationProbeReportSchema,
        response: {
          200: simulationProbeReportResponseSchema,
          409: simulationProbeReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await probe.report(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  typed.post(
    '/internal/simulations/inspections/heartbeat',
    {
      schema: {
        body: simulationInspectionHeartbeatSchema,
        response: {
          200: simulationLeaseResponseSchema,
          409: simulationLeaseResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const lease = await inspection.heartbeat(request.body);
      return reply.code(lease.kind === 'held' ? 200 : 409).send(lease);
    },
  );

  typed.post(
    '/internal/simulations/inspections/report',
    {
      // Every page of every list a server answered, whole.
      bodyLimit: 16 * 1024 * 1024,
      schema: {
        body: simulationInspectionReportSchema,
        response: {
          200: simulationInspectionReportResponseSchema,
          409: simulationInspectionReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await inspection.report(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  // The persona's page answers for an inspection's sign-in: the persona
  // route's own body and answer, the inspection in a header. The runner
  // process asks under its stamp, as it asks for everything else.
  typed.post(
    '/internal/simulations/inspections/persona',
    {
      config: { deadlineMs: personaDeadlineMs },
      schema: {
        headers: z.object({ [SIMULATION_INSPECTION_HEADER]: z.uuid() }),
        body: simulationPersonaPageSchema,
        response: {
          200: simulationPersonaPageAnswerSchema,
          404: z.object({ kind: z.literal('unknown_inspection') }).strict(),
        },
      },
    },
    async (request, reply) => {
      // Fastify starts the route's deadline when it routes the request,
      // before the hooks and the body: this is a few milliseconds later.
      const answerBy = Date.now() + personaDeadlineMs;
      const inspectionId = request.headers[SIMULATION_INSPECTION_HEADER];
      const outcome = await inspection.answerPage(
        inspectionId,
        request.body,
        request.signal,
        {
          answerBy,
          // A refusal a wait may get past: a warn while the persona tries
          // again (error-handling.md); the last one is the route's error.
          onRefusal: (err) =>
            request.log.warn(
              { err, inspectionId },
              'persona rate limited; waiting to ask again',
            ),
        },
      );
      if (outcome.kind === 'unknown_inspection')
        return reply.code(404).send(outcome);
      if (outcome.kind === 'unavailable')
        throw new SimulationPersonaUnavailableError(outcome.reason);
      if (outcome.kind === 'failed')
        throw new TerminalThirdPartyError(outcome.reason, {
          cause: outcome.error,
        });
      if (outcome.kind !== 'page')
        throw new TerminalThirdPartyError(
          'The persona answered a page with words.',
        );
      request.log.info({ inspectionId }, 'persona read an inspection page');
      return reply.code(200).send(outcome.answer);
    },
  );

  return Promise.resolve();
};
