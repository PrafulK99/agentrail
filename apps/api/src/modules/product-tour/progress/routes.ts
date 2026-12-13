import {
  tourProgressListSchema,
  type TourProgressPatch,
  tourProgressParamsSchema,
  tourProgressPatchSchema,
  tourProgressSchema,
} from '@agentrail/contracts';
import type { FastifyPluginAsync } from 'fastify';
import { NotFoundError } from '../../../errors/index.js';
import { identityContextOf } from '../../../plugins/authentication.js';
import type { TourProgressService } from './service.js';

export const tourProgressRoutes: FastifyPluginAsync<{
  service: TourProgressService;
}> = (app, { service }) => {
  const preHandler = [app.requireActiveIdentity, app.requireHumanSession];
  app.get(
    '/v1/me/tour-progress',
    {
      exposeHeadRoute: false,
      preHandler,
      schema: {
        operationId: 'listTourProgress',
        summary: 'List the signed-in person’s page tours',
        response: { 200: tourProgressListSchema },
      },
    },
    (request) => service.list(identityContextOf(request).userId),
  );

  app.patch<{ Params: { tourId: string }; Body: TourProgressPatch }>(
    '/v1/me/tour-progress/:tourId',
    {
      preHandler,
      schema: {
        operationId: 'saveTourProgress',
        summary: 'Save the signed-in person’s progress on a page tour',
        params: tourProgressParamsSchema,
        body: tourProgressPatchSchema,
        response: { 200: tourProgressSchema },
      },
    },
    (request) =>
      service.save(
        identityContextOf(request).userId,
        request.params.tourId,
        request.body,
      ),
  );

  app.post<{ Params: { tourId: string } }>(
    '/v1/me/tour-progress/:tourId/replay',
    {
      preHandler,
      schema: {
        operationId: 'replayTourProgress',
        summary: 'Restart a page tour for the signed-in person',
        params: tourProgressParamsSchema,
        response: { 200: tourProgressSchema },
      },
    },
    async (request) => {
      const progress = await service.replay(
        identityContextOf(request).userId,
        request.params.tourId,
      );
      if (!progress) throw new NotFoundError('This tour has not started yet.');
      return progress;
    },
  );
  return Promise.resolve();
};
