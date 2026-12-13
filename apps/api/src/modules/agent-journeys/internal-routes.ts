import { verifyAgentJourneyToken } from '@agentrail/simulation-tokens';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';

import { AuthenticationError, ConflictError } from '../../errors/index.js';
import type { JourneyRecordService } from './record-service.js';
import {
  agentJourneyParamsSchema,
  journeyRecordSchema,
  journeyReportResponseSchema,
} from './schema.js';

export interface JourneyInternalRoutesOptions {
  readonly records: JourneyRecordService;
  /** Signs journey tokens; held by this API alone. */
  readonly reportSecret: string;
}

/**
 * What a journey's sandbox reports, outside our network.
 *
 * **The journey token is checked on `onRequest`**, before the body is read,
 * as the stamps of our own hosts are (`access/stamp-authentication.ts`): a
 * caller that proved nothing is told only "no", and the route's 16 MB is
 * never buffered for it. A token opens its own journey's route, until the
 * sandbox's time limit.
 *
 * **16 MB**, as the simulations' report route allows, for the same reason: a
 * journey places no ceiling on what it reads, and each report carries every
 * page read so far (decided 2026-10-12).
 */
export const journeyInternalRoutes: FastifyPluginAsync<
  JourneyInternalRoutesOptions
> = (app, { records, reportSecret }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // `async`: Fastify waits on what a hook returns when it takes no `done`.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  app.addHook('onRequest', async (request: FastifyRequest) => {
    const parsed = agentJourneyParamsSchema.safeParse(request.params);
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ')
      ? header.slice('Bearer '.length)
      : undefined;
    const verification =
      parsed.success && token !== undefined
        ? verifyAgentJourneyToken({
            secret: reportSecret,
            token,
            journeyId: parsed.data.journeyId,
            now: new Date(),
          })
        : ({ kind: 'invalid', reason: 'absent' } as const);
    if (verification.kind !== 'valid') {
      request.log.warn(
        { reason: verification.reason },
        'refused a report to the agent journey routes',
      );
      throw new AuthenticationError(
        'This request is not signed correctly. Send it again with a valid signature.',
      );
    }
  });

  typed.post(
    '/internal/agent-journeys/:journeyId/record',
    {
      bodyLimit: 16 * 1024 * 1024,
      schema: {
        params: agentJourneyParamsSchema,
        body: journeyRecordSchema,
        response: { 200: journeyReportResponseSchema },
      },
    },
    async (request) => {
      const outcome = await records.report({
        journeyId: request.params.journeyId,
        record: request.body,
      });
      if (outcome.kind === 'ended')
        throw new ConflictError(
          'This journey has ended, so it takes no more reports.',
        );
      // Logged with its error and reported to Sentry: only a person can fix
      // an image without Claude Code in it.
      if (outcome.agentError !== undefined)
        app.reportFailure(outcome.agentError);
      return { stored: true as const };
    },
  );

  return Promise.resolve();
};
