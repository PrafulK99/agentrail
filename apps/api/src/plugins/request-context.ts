import { randomUUID } from 'node:crypto';

import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import { InvariantViolationError } from '../errors/index.js';
import {
  withCorrelation,
  type Correlation,
} from '../observability/correlation.js';

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string;
    /**
     * This request's ids. Every log line and report made while serving it
     * carries them; authentication adds who made it once that is known. Null
     * only until the request is first seen; read it through `correlationOf`.
     */
    correlation: Correlation | null;
  }
}

/**
 * The single source of request identity. Fastify only accepts an id generator
 * at the factory, so any instance registering `requestContextPlugin` must pass
 * this as `genReqId` — otherwise ids fall back to Fastify's `req-N` counter.
 */
export const createRequestId = (): string => randomUUID();

/** The request's ids, which every request has from its first hook on. */
export function correlationOf(request: FastifyRequest): Correlation {
  if (request.correlation === null) {
    throw new InvariantViolationError('A request was served without its ids');
  }
  return request.correlation;
}

const registerRequestContext: FastifyPluginCallback = (app, _options, done) => {
  app.decorateRequest('requestId', '');
  app.decorateRequest('correlation', null);
  app.addHook('onRequest', (request, reply, next) => {
    // Adopt Fastify's generated id rather than minting a second one, so
    // request.log records and the client-facing header agree.
    request.requestId = request.id;
    const correlation: Correlation = {
      requestId: request.id,
      ...(request.routeOptions.url ? { route: request.routeOptions.url } : {}),
    };
    request.correlation = correlation;
    reply.header('x-request-id', request.requestId);
    // Everything that serves the request runs inside this, body reading
    // included: Node 24 carries the store through the stream's events
    // (measured over a real socket).
    withCorrelation(correlation, next);
  });
  // The workspace a route names, once its schema has checked the id: every
  // line and report from then on says which workspace the work was for. A
  // request refused before this is answered 4xx and never reported.
  app.addHook('preHandler', (request, _reply, next) => {
    const workspaceId: unknown = Reflect.get(
      request.params ?? {},
      'workspaceId',
    );
    if (typeof workspaceId === 'string') {
      correlationOf(request).workspaceId = workspaceId;
    }
    next();
  });
  done();
};

export const requestContextPlugin = fastifyPlugin(registerRequestContext, {
  name: 'request-context',
});
