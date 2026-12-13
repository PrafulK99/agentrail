import {
  simulationPersonaPageAnswerSchema,
  simulationPersonaReplySchema,
  simulationPersonaRequestSchema,
} from '@agentrail/contracts';
import { z } from 'zod';
import { SIMULATION_GATEWAY_EXECUTION_HEADER } from '@agentrail/simulation-tokens';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  SimulationPersonaUnavailableError,
  TerminalThirdPartyError,
} from '../../errors/index.js';
import { requireGatewayStamp } from '../simulations/gateway-authentication.js';
import { personaHeadersSchema, unknownExecutionSchema } from './schema.js';
import type { SimulationPersonaService } from './service.js';

export interface SimulationPersonaRoutesOptions {
  readonly persona: SimulationPersonaService;
  /** Shared with the gateway, which signs run tokens' calls with it. */
  readonly runTokenSecret: string;
  /**
   * The route's deadline. A reply waits on Claude and Workers AI: measured,
   * half of Workers AI's within 12 s and the slowest of 600 at 114 s, past an
   * ordinary route's 60 s.
   */
  readonly deadlineMs: number;
}

/**
 * What the credential gateway calls when the agent stops to ask the
 * developer something: the persona's reply. Stamped as the usage report is,
 * so only the gateway, never a container, can ask. The body is the image's
 * question as it sent it, which the gateway streams on without reading; the
 * execution is the gateway's header. Its size is bounded by Fastify's default
 * body limit, as every route without one of its own is.
 */
export const simulationPersonaRoutes: FastifyPluginAsync<
  SimulationPersonaRoutesOptions
> = (app, { persona, runTokenSecret, deadlineMs }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  app.addHook('onRequest', requireGatewayStamp(runTokenSecret));

  typed.post(
    '/internal/simulations/persona',
    {
      config: { deadlineMs },
      schema: {
        headers: personaHeadersSchema,
        body: simulationPersonaRequestSchema,
        response: {
          200: z.union([
            simulationPersonaReplySchema,
            simulationPersonaPageAnswerSchema,
          ]),
          404: unknownExecutionSchema,
        },
      },
    },
    async (request, reply) => {
      // Fastify starts the route's deadline when it routes the request,
      // before the hooks and the body: this is a few milliseconds later.
      const answerBy = Date.now() + deadlineMs;
      const executionId = request.headers[SIMULATION_GATEWAY_EXECUTION_HEADER];
      // A question's driver ends its agent on any answer but a reply, so
      // whenever it reads one the attempt is stopping for a reason of ours.
      // Not a page's: a failed page leaves the action undone and the run
      // going. Not when the driver has gone, and reads nothing.
      const question = !('purpose' in request.body);
      const driverReadsFailure = () =>
        question && (reply.sent || !request.signal.aborted);
      let outcome;
      try {
        outcome = await persona.answer(
          executionId,
          request.body,
          request.signal,
          {
            answerBy,
            // A refusal a wait may get past: a warn while the persona tries
            // again (error-handling.md); the last one is the route's error.
            onRefusal: (err) =>
              request.log.warn(
                { err, executionId },
                'persona rate limited; waiting to ask again',
              ),
          },
        );
      } catch (error: unknown) {
        // Ours, whatever it is; the error handler reports it.
        if (driverReadsFailure()) await persona.recordUnanswered(executionId);
        throw error;
      }
      // The route's deadline answered first: the driver read its 503.
      if (reply.sent) {
        if (question) await persona.recordUnanswered(executionId);
        return reply;
      }
      if (outcome.kind === 'unknown_execution') {
        return reply.code(404).send(outcome);
      }
      // One line per call: what it took, never what was asked or answered.
      // A failure's error is logged and reported by the error handler, from
      // the cause below.
      if (outcome.kind === 'unavailable') {
        if (driverReadsFailure()) await persona.recordUnanswered(executionId);
        throw new SimulationPersonaUnavailableError(outcome.reason);
      }
      if (outcome.kind === 'failed') {
        // The driver went before the persona answered, which cancelled the
        // persona's model call: its attempt ended without the answer, as a
        // run stopped at its time budget does (prod, 2026-11-19: three runs
        // at 30 minutes, each reported as the persona failing). Nobody reads
        // this answer and nothing of ours failed; a control plane the
        // gateway lost is the gateway's to report. The connection is gone,
        // so nothing is sent.
        if (request.signal.aborted) {
          request.log.info(
            { executionId, reason: outcome.reason, ...outcome.call },
            'persona call left unanswered: the driver stopped waiting',
          );
          return reply.hijack();
        }
        // The cause on this line too, so the line that says the persona
        // failed says why (prod, 2026-11-19: it named no cause).
        request.log.warn(
          {
            executionId,
            reason: outcome.reason,
            ...(outcome.error ? { err: outcome.error } : {}),
            ...outcome.call,
          },
          'persona failed',
        );
        if (driverReadsFailure()) await persona.recordUnanswered(executionId);
        throw new TerminalThirdPartyError(outcome.reason, {
          cause: outcome.error,
        });
      }
      if (outcome.kind === 'page') {
        request.log.info({ executionId }, 'persona read a page');
        return reply.code(200).send(outcome.answer);
      }
      request.log.info({ executionId, ...outcome.call }, 'persona answered');
      return reply.code(200).send({
        reply: outcome.reply,
        ...(outcome.action ? { action: outcome.action } : {}),
      });
    },
  );

  return Promise.resolve();
};
