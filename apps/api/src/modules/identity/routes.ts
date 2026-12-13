import type { FastifyPluginAsync } from 'fastify';

import { identityBootstrapResponseSchema } from './schema.js';
import type { IdentityService } from './service.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import { principalOf } from '../../plugins/authentication.js';

interface IdentityRoutesOptions {
  identityService: IdentityService;
  accountObserver?: AccountObserver;
}

export const identityRoutes: FastifyPluginAsync<IdentityRoutesOptions> = (
  app,
  { identityService, accountObserver },
) => {
  app.post(
    '/v1/auth/bootstrap',
    {
      preHandler: [
        app.requireAuthToken,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'bootstrapIdentity',
        summary: "Create or refresh the signed-in user's identity",
        response: { 200: identityBootstrapResponseSchema },
      },
    },
    async (request) =>
      identityService.bootstrap(
        principalOf(request),
        accountObserver && {
          // Only the bootstrap that made the account is a sign-up.
          onCreated: (account) => {
            accountObserver.observe(request, () => ({
              surface: 'browser',
              checkpoint: 'signup',
              authMethod: 'unknown',
              principalId: account.userId,
              account: { kind: 'user', id: account.userId },
              email: account.email,
              emailVerified: true,
              idempotencyKey: `signup:${account.userId}`,
            }));
          },
        },
      ),
  );
  return Promise.resolve();
};
