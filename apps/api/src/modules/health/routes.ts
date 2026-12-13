import {
  healthResponseSchema,
  readinessAvailableResponseSchema,
  readinessUnavailableResponseSchema,
  type HealthResponse,
  type ReadinessAvailableResponse,
  type ReadinessUnavailableResponse,
} from '@agentrail/contracts';
import type { FastifyInstance, FastifyPluginCallback } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import { translateDatabaseError } from '../../errors/database-error.js';

/** `/health`: the process answers. Nothing it depends on is checked. */
function addLiveness(app: FastifyInstance): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/health',
    {
      schema: {
        response: { 200: healthResponseSchema },
      },
    },
    (): HealthResponse => ({ status: 'ok' }),
  );
}

export interface LivenessRoutesOptions {
  /**
   * The process's own loop is alive: the ingest worker's flushes make
   * progress. Never whether what it writes to answers. Absent, answering is
   * alive enough.
   */
  readonly alive?: () => boolean;
}

/** `/health` alone, for a role with no route that needs the database. */
export const livenessRoutes: FastifyPluginCallback<LivenessRoutesOptions> = (
  app,
  { alive },
  done,
) => {
  if (alive === undefined) {
    addLiveness(app);
    done();
    return;
  }
  app.withTypeProvider<ZodTypeProvider>().get(
    '/health',
    {
      schema: {
        response: {
          200: healthResponseSchema,
          503: readinessUnavailableResponseSchema,
        },
      },
    },
    async (
      _request,
      reply,
    ): Promise<HealthResponse | ReadinessUnavailableResponse> => {
      if (alive()) return { status: 'ok' };
      return reply.code(503).send({ status: 'unavailable' });
    },
  );
  done();
};

/** `/health`, and `/ready`: the database answers too. */
export const healthRoutes: FastifyPluginCallback = (app, _options, done) => {
  addLiveness(app);
  app.withTypeProvider<ZodTypeProvider>().get(
    '/ready',
    {
      schema: {
        response: {
          200: readinessAvailableResponseSchema,
          503: readinessUnavailableResponseSchema,
        },
      },
    },
    async (
      request,
      reply,
    ): Promise<ReadinessAvailableResponse | ReadinessUnavailableResponse> => {
      try {
        await app.db.executeQuery({
          sql: 'select 1',
          parameters: [],
          query: {} as never,
          queryId: {} as never,
        });
        return { status: 'ready' };
      } catch (error) {
        // Any failure of `select 1` means not ready; the 503 does not say why.
        // Translated first, as every logged database error is.
        request.log.error(
          { err: translateDatabaseError(error) },
          'Readiness check failed',
        );
        return reply.code(503).send({ status: 'unavailable' });
      }
    },
  );
  done();
};
