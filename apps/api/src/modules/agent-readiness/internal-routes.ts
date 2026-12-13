import { verifyReadinessWorkerStamp } from '@agentrail/simulation-tokens';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { requireStamp } from '../../access/stamp-authentication.js';
import type { ReadinessExecutionService } from './execution-service.js';
import {
  agentReadinessCaptureReportResponseSchema,
  agentReadinessCaptureReportSchema,
  agentReadinessClaimRequestSchema,
  agentReadinessClaimResponseSchema,
  agentReadinessReportResponseSchema,
  agentReadinessReportSchema,
  agentReadinessStageResponseSchema,
  agentReadinessStageSchema,
} from './schema.js';

export interface ReadinessInternalRoutesOptions {
  readonly execution: ReadinessExecutionService;
  /** Shared with every readiness worker. Never sent; only proofs of it are. */
  readonly workerSecret: string;
}

/**
 * What a readiness worker calls: ask for work, forward each reading step as
 * its collector begins it, say how a scan ended, say what a Brand Vault
 * capture read.
 *
 * **Every one requires a readiness stamp**, checked by one `onRequest` hook
 * on this plugin, so another route cannot arrive unauthenticated by being
 * forgotten, and nobody's body is read before they have said who they are. A readiness
 * stamp has its own signed prefix: it opens no simulation route, and a runner
 * stamp opens neither of these.
 *
 * **`workerId` is data, not authority.** It is recorded on the scan; what
 * protects a scan from a stale worker is the scan's state.
 */
export const readinessInternalRoutes: FastifyPluginAsync<
  ReadinessInternalRoutesOptions
> = (app, { execution, workerSecret }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  app.addHook(
    'onRequest',
    requireStamp({
      secret: workerSecret,
      verify: verifyReadinessWorkerStamp,
      refusal: 'refused a call to the internal agent-readiness routes',
    }),
  );

  typed.post(
    '/internal/agent-readiness/claim',
    {
      schema: {
        body: agentReadinessClaimRequestSchema,
        response: { 200: agentReadinessClaimResponseSchema },
      },
    },
    async (request) => ({
      assignments: await execution.claim(request.body),
    }),
  );

  typed.post(
    '/internal/agent-readiness/stage',
    {
      schema: {
        body: agentReadinessStageSchema,
        response: {
          200: agentReadinessStageResponseSchema,
          409: agentReadinessStageResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await execution.stage(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  typed.post(
    '/internal/agent-readiness/report',
    {
      schema: {
        body: agentReadinessReportSchema,
        response: {
          200: agentReadinessReportResponseSchema,
          409: agentReadinessReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await execution.report(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  typed.post(
    '/internal/agent-readiness/capture-report',
    {
      schema: {
        body: agentReadinessCaptureReportSchema,
        response: {
          200: agentReadinessCaptureReportResponseSchema,
          409: agentReadinessCaptureReportResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await execution.reportCapture(request.body);
      return reply.code(outcome.kind === 'lost' ? 409 : 200).send(outcome);
    },
  );

  return Promise.resolve();
};
