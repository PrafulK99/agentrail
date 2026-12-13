import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  createJsonSchemaTransform,
  createJsonSchemaTransformObject,
} from '@fastify/type-provider-zod';
import type { FastifyPluginAsync, RouteOptions } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import { z } from 'zod';

import { InvariantViolationError } from '../errors/index.js';
import type { ApiConfig } from './config.js';

/** Response headers by status code, as the description lists them. */
export type ResponseHeaders = Readonly<
  Record<
    number,
    Readonly<
      Record<string, { readonly type: 'string'; readonly description: string }>
    >
  >
>;

/** One HTTP bearer security scheme an extension adds to the public description. */
export interface OpenapiSecurityScheme {
  readonly type: 'http';
  readonly scheme: 'bearer';
  readonly bearerFormat?: string;
  readonly description?: string;
}

/** Public OpenAPI metadata an API extension contributes alongside Core's. */
export interface ExtensionOpenapi {
  readonly publicUnversionedPaths?: readonly string[];
  readonly securitySchemes?: Readonly<Record<string, OpenapiSecurityScheme>>;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Headers a route's responses carry, by status code, for the
     * description: Zod response schemas describe only the body.
     */
    openapiResponseHeaders?: ResponseHeaders;
    openapiSuccessContentType?: string;
  }
}

// Request validation uses Zod's global metadata registry for stable runtime
// contracts. Swagger resolves parameter refs before its final transform runs,
// so use an empty documentation registry and inline those schemas instead of
// emitting unresolved component references.
const openapiSchemaRegistry = z.registry<{
  id?: string;
  [key: string]: unknown;
}>();
/**
 * Zod writes a self-referencing schema (`z.json()`, any JSON value) as a
 * definition in a separate `__shared` part, and the type provider keeps only
 * the route's own part, so every reference to it dangled
 * (turkerdev/fastify-type-provider-zod#210) and agents rejected the whole
 * description. Each such reference is written as `{}`, JSON Schema's "any
 * value", which is what `z.json()` accepts; any other self-referencing schema
 * in a route would be described as "any value" too.
 */
const SHARED_DEFINITION = /#\/(?:\$defs|definitions)\//;
function inlineSharedReferences(ctx: { jsonSchema: object }): void {
  const sharedReference = (value: unknown): boolean =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { $ref?: unknown }).$ref === 'string' &&
    SHARED_DEFINITION.test((value as { $ref: string }).$ref);
  const visit = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return;
    const container = node as Record<string, unknown>;
    for (const key of Object.keys(container)) {
      if (sharedReference(container[key])) container[key] = {};
      else visit(container[key]);
    }
  };
  visit(ctx.jsonSchema);
}

const openapiTransform = createJsonSchemaTransform({
  schemaRegistry: openapiSchemaRegistry,
  zodToJsonConfig: { override: inlineSharedReferences },
});
const customerApiTransform = createJsonSchemaTransform({
  schemaRegistry: openapiSchemaRegistry,
  zodToJsonConfig: {
    override(ctx) {
      inlineSharedReferences(ctx);
      // Keep the customer field descriptions without restoring the IDs that
      // make Swagger emit unresolved parameter references.
      const description = z.globalRegistry.get(ctx.zodSchema)?.description;
      if (typeof description === 'string')
        ctx.jsonSchema.description = description;
    },
  },
});
/**
 * Adds response headers and the success media type after Zod translation.
 * Copy each transformed response because the provider caches it per schema.
 */
function withResponseDocumentation(
  transformed: ReturnType<typeof openapiTransform>,
  headers: ResponseHeaders | undefined,
  successContentType?: string,
): ReturnType<typeof openapiTransform> {
  if (headers === undefined && successContentType === undefined)
    return transformed;
  const schema = transformed.schema as {
    response?: Record<string, object>;
  };
  const response = { ...schema.response };
  for (const [status, described] of Object.entries(headers ?? {})) {
    const body = response[status];
    if (body === undefined)
      throw new InvariantViolationError(
        `${transformed.url} describes headers for a ${status} response it does not declare`,
      );
    response[status] = { ...body, headers: described };
  }
  if (successContentType !== undefined) {
    const success = response['200'] as { headers?: object } | undefined;
    if (success === undefined)
      throw new InvariantViolationError(
        `${transformed.url} describes a media type for a missing 200 response`,
      );
    const { headers: successHeaders, ...body } = success;
    response['200'] = {
      ...(successHeaders === undefined ? {} : { headers: successHeaders }),
      content: { [successContentType]: { schema: body } },
    };
  }
  return { ...transformed, schema: { ...schema, response } };
}

const openapiTransformObject = createJsonSchemaTransformObject({
  schemaRegistry: openapiSchemaRegistry,
});

/**
 * Routes outside `/v1` that the public API description includes: the
 * authentication discovery an agent reads before it has a token.
 */
const PUBLIC_UNVERSIONED_PATHS = new Set([
  '/.well-known/oauth-protected-resource',
  '/auth.md',
]);

/**
 * Whether a path belongs to the public API description. Internal worker and
 * runner routes, webhooks, health and Inngest stay out of it.
 */
export function isPublicApiPath(
  path: string,
  extraUnversionedPaths?: ReadonlySet<string>,
): boolean {
  return (
    path.startsWith('/v1/') ||
    PUBLIC_UNVERSIONED_PATHS.has(path) ||
    extraUnversionedPaths?.has(path) === true
  );
}

interface OpenapiDocument {
  paths?: Record<string, unknown>;
  components?: { securitySchemes?: Record<string, unknown> };
  [key: string]: unknown;
}

/**
 * The full description narrowed to the public paths and the public security
 * schemes they use: a session or token, the Customer API's key, and any
 * scheme an extension contributes. Served at `/openapi.json`, describing what
 * this deployment registered, and committed as `agentrail/apps/api/openapi.json`,
 * which a test keeps equal to the routes of the complete API with every optional
 * module on.
 */
function publicApiDescription(
  document: OpenapiDocument,
  extraUnversionedPaths: ReadonlySet<string>,
  extraSchemeNames: readonly string[],
): OpenapiDocument {
  const schemes = document.components?.securitySchemes;
  const securitySchemes: Record<string, unknown> = {
    bearerAuth: schemes?.bearerAuth,
    apiKeyAuth: schemes?.apiKeyAuth,
    localSession: schemes?.localSession,
    localLoopbackSession: schemes?.localLoopbackSession,
    csrfToken: schemes?.csrfToken,
  };
  for (const name of extraSchemeNames) {
    if (schemes?.[name] !== undefined) securitySchemes[name] = schemes[name];
  }
  return {
    ...document,
    paths: Object.fromEntries(
      Object.entries(document.paths ?? {}).filter(([path]) =>
        isPublicApiPath(path, extraUnversionedPaths),
      ),
    ),
    components: {
      ...document.components,
      securitySchemes,
    },
  };
}

function methodsOf(route: RouteOptions): string[] {
  return Array.isArray(route.method) ? route.method : [route.method];
}

const registerOpenapi: FastifyPluginAsync<
  Pick<ApiConfig, 'appEnv'> & {
    readonly extensions?: readonly ExtensionOpenapi[];
  }
> = async (app, { appEnv, extensions = [] }) => {
  const extraUnversionedPaths = new Set(
    extensions.flatMap((extension) => extension.publicUnversionedPaths ?? []),
  );
  const extraSecuritySchemes: Record<string, OpenapiSecurityScheme> = {};
  for (const extension of extensions) {
    for (const [name, scheme] of Object.entries(
      extension.securitySchemes ?? {},
    )) {
      if (
        [
          'bearerAuth',
          'apiKeyAuth',
          'workosWebhookSignature',
          'localSession',
          'localLoopbackSession',
          'csrfToken',
        ].includes(name) ||
        name in extraSecuritySchemes
      )
        throw new InvariantViolationError(
          `Duplicate OpenAPI security scheme: ${name}`,
        );
      extraSecuritySchemes[name] = scheme;
    }
  }
  const extraSchemeNames = Object.keys(extraSecuritySchemes);
  // Agents and clients generate against operation IDs, and the summary is
  // what a reader of the description sees first, so every public operation
  // carries both and no two share an ID. Fastify adds a HEAD route for each
  // GET with the same schema; the description leaves HEAD out. Problems are
  // collected as routes register and refuse startup together: a throw inside
  // a route plugin would escape it instead of failing `ready()`.
  const operationIds = new Set<string>();
  const problems: string[] = [];
  app.addHook('onRoute', (route) => {
    if (
      !isPublicApiPath(route.url, extraUnversionedPaths) ||
      methodsOf(route).every((method) => method === 'HEAD')
    ) {
      return;
    }
    const label = `${methodsOf(route).join(',')} ${route.url}`;
    const { operationId, summary } = route.schema ?? {};
    if (typeof operationId !== 'string' || typeof summary !== 'string') {
      problems.push(
        `${label} is in the public API description and needs schema.operationId and schema.summary`,
      );
      return;
    }
    if (operationIds.has(operationId)) {
      problems.push(
        `${label} reuses operationId ${operationId}; each public operation needs its own`,
      );
    }
    operationIds.add(operationId);
  });
  app.addHook('onReady', () => {
    if (problems.length > 0) {
      return Promise.reject(new InvariantViolationError(problems.join('\n')));
    }
    return Promise.resolve();
  });

  await app.register(swagger, {
    openapi: {
      info: { title: 'Agentrail API', version: '1.0.0' },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
          // The Customer API's only scheme: a workspace API key, `ar_live_…`.
          apiKeyAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'API Key',
          },
          localSession: {
            type: 'apiKey',
            in: 'cookie',
            name: '__Host-agentrail_session',
          },
          localLoopbackSession: {
            type: 'apiKey',
            in: 'cookie',
            name: 'agentrail_session',
            description: 'Loopback HTTP only.',
          },
          csrfToken: { type: 'apiKey', in: 'header', name: 'X-CSRF-Token' },
          ...extraSecuritySchemes,
          workosWebhookSignature: {
            type: 'apiKey',
            in: 'header',
            name: 'workos-signature',
          },
        },
      },
    },
    transform: (document) =>
      withResponseDocumentation(
        document.route.config?.customerApi === true
          ? customerApiTransform(document)
          : openapiTransform(document),
        document.route.config?.openapiResponseHeaders,
        document.route.config?.openapiSuccessContentType,
      ),
    transformObject: (document) => {
      // Swagger marks every declared body required. Mute accepts no body.
      if ('openapiObject' in document) {
        const mute =
          document.openapiObject.paths?.[
            '/v1/workspaces/{workspaceId}/recommendations/{recommendationId}/mute'
          ]?.post;
        if (mute?.requestBody && 'content' in mute.requestBody)
          mute.requestBody.required = false;
      }
      return openapiTransformObject(document);
    },
  });

  app.get('/openapi.json', { schema: { hide: true } }, () =>
    publicApiDescription(
      app.swagger() as OpenapiDocument,
      extraUnversionedPaths,
      extraSchemeNames,
    ),
  );

  // The interactive explorer documents every route, internal ones included,
  // so it stays out of test and prod.
  if (appEnv === 'local' || appEnv === 'dev') {
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }
};

export const openapiPlugin = fastifyPlugin(registerOpenapi, {
  name: 'openapi',
});
