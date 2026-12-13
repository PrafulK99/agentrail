import rateLimit from '@fastify/rate-limit';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import { InvariantViolationError, RateLimitedError } from '../errors/index.js';
import type { AuthenticatedPrincipal } from '../ports/external-auth-access-token.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    authTenancyRateLimited?: true;
    /**
     * A Customer API route: authenticated by an API key alone, limited per
     * key, and described with the `apiKeyAuth` scheme.
     */
    customerApi?: true;
  }
}

const AUTHENTICATED_ROUTE_MAX = 10;
const AUTHENTICATED_ROUTE_WINDOW = '1 minute';

function verifiedRateLimitKey(request: {
  principal: AuthenticatedPrincipal | null;
  identityContext: {
    attribution: {
      caller:
        | { type: 'user'; userId: string }
        | { type: 'support' | 'agent' | 'app'; ref: string };
    };
  } | null;
}): string {
  if (request.principal?.mode === 'impersonated_user') {
    return `support:${request.principal.caller.ref.trim().toLowerCase()}:${request.principal.externalAuthSessionId}`;
  }
  // One app serves many users, so its key is the authorization, not the app.
  if (request.principal?.mode === 'connected_app') {
    return `app:${request.principal.caller.ref}:${request.principal.externalAuthSessionId}`;
  }
  const resolvedCaller = request.identityContext?.attribution.caller;
  if (resolvedCaller?.type === 'user') return `user:${resolvedCaller.userId}`;
  if (resolvedCaller) return `${resolvedCaller.type}:${resolvedCaller.ref}`;

  const principalCaller = request.principal?.caller;
  if (!principalCaller) {
    throw new InvariantViolationError(
      'Rate limit key requires an authenticated request',
    );
  }
  return principalCaller.type === 'user'
    ? `user:${principalCaller.externalAuthUserId}`
    : `${principalCaller.type}:${principalCaller.ref}`;
}

const registerRateLimit: FastifyPluginAsync = async (app) => {
  await app.register(rateLimit, {
    global: false,
    keyGenerator: verifiedRateLimitKey,
    errorResponseBuilder: () => new RateLimitedError(),
  });
};

/**
 * Each Customer API key has a read bucket (every GET) and a write bucket
 * (every POST), per minute. The limiter runs
 * after `requireApiKey`, so a refused key counts against no bucket.
 */
const CUSTOMER_API_READS_PER_MINUTE = 600;
const CUSTOMER_API_WRITES_PER_MINUTE = 60;

function customerApiRateLimit(bucket: 'read' | 'write', max: number) {
  return {
    max,
    timeWindow: '1 minute',
    keyGenerator: (request: FastifyRequest) => {
      if (request.apiKeyContext === null) {
        throw new InvariantViolationError(
          'A Customer API rate limit ran before its API key was found',
        );
      }
      return `api_key:${request.apiKeyContext.principal.caller.ref}:${bucket}`;
    },
  } as const;
}

export const customerApiReadRateLimit = customerApiRateLimit(
  'read',
  CUSTOMER_API_READS_PER_MINUTE,
);
export const customerApiWriteRateLimit = customerApiRateLimit(
  'write',
  CUSTOMER_API_WRITES_PER_MINUTE,
);

/** Marks a Customer API route for its description's security and 429. */
export const customerApiRouteConfig = { customerApi: true } as const;

export const authenticatedRouteRateLimit = {
  max: AUTHENTICATED_ROUTE_MAX,
  timeWindow: AUTHENTICATED_ROUTE_WINDOW,
} as const;

// This marks the exact routes where the Fastify limiter is attached, so the
// OpenAPI contract cannot claim 429 behavior on unrelated endpoints.
export const authenticatedRateLimitedRouteConfig = {
  authTenancyRateLimited: true,
} as const;

export const rateLimitPlugin = fastifyPlugin(registerRateLimit, {
  name: 'rate-limit',
});
