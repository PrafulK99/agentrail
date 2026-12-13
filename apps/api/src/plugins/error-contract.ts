import { publicErrorResponseSchema } from '@agentrail/contracts';
import type { FastifyPluginCallback, RouteOptions } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * A `/v1` route anyone may call with no credential, such as a feedback
     * project's collection endpoint. Its description claims no security.
     */
    unauthenticated?: true;
    /**
     * A named security scheme declared in OpenAPI components (for example,
     * an extension's scheme), replacing the default bearerAuth for this route.
     */
    securityScheme?: string;
  }
}

const errorStatusCodes = [
  400, 401, 403, 404, 409, 413, 422, 500, 502, 503,
] as const;

const rateLimitStatusCode = 429;

function routeSecurity(
  route: RouteOptions,
): Record<string, string[]>[] | undefined {
  if (route.url.startsWith('/v1/auth/local/')) {
    return route.url === '/v1/auth/local/refresh' ||
      route.url === '/v1/auth/local/logout'
      ? [
          { localSession: [], csrfToken: [] },
          { localLoopbackSession: [], csrfToken: [] },
        ]
      : [];
  }
  if (route.config?.unauthenticated) {
    return [];
  }
  if (route.config?.customerApi) {
    return [{ apiKeyAuth: [] }];
  }
  if (route.config?.securityScheme) {
    return [{ [route.config.securityScheme]: [] }];
  }
  if (route.url.startsWith('/v1/')) {
    return [{ bearerAuth: [] }];
  }
  if (route.url === '/webhooks/workos') {
    return [{ workosWebhookSignature: [] }];
  }
  return undefined;
}

const registerErrorContract: FastifyPluginCallback = (app, _options, done) => {
  app.addHook('onRoute', (route: RouteOptions) => {
    const schema = route.schema ?? {};
    const response: Record<number, unknown> = { ...(schema.response ?? {}) };
    for (const statusCode of errorStatusCodes) {
      response[statusCode] ??= publicErrorResponseSchema;
    }
    if (
      route.url.startsWith('/v1/auth/local/') ||
      route.config?.authTenancyRateLimited ||
      route.config?.customerApi
    ) {
      response[rateLimitStatusCode] ??= publicErrorResponseSchema;
    }
    const security = routeSecurity(route);
    route.schema = {
      ...schema,
      response,
      ...(security ? { security } : {}),
    };
  });
  done();
};

export const errorContractPlugin = fastifyPlugin(registerErrorContract, {
  name: 'error-contract',
});
