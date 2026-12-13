import type { FastifyPluginAsync } from 'fastify';

import { authEventRoutes } from './routes.js';
import type { AuthEventService } from './service.js';

interface AuthEventModuleOptions {
  authEventService: AuthEventService;
  bodyLimitBytes: number;
}

export const authEventModule: FastifyPluginAsync<
  AuthEventModuleOptions
> = async (app, options) => {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser(
    /^application\/json(?:;\s*charset=[^;]+)?$/i,
    { parseAs: 'buffer' },
    (_request, body, done) => done(null, body),
  );
  await app.register(authEventRoutes, options);
};

export {
  createAuthEventService,
  type AuthEventPublisher,
  type AuthEventService,
  type AuthJourneySteps,
} from './service.js';
