import type { FastifyPluginCallback } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import type { ApiConfig } from './config.js';

const registerObservability: FastifyPluginCallback<
  Pick<ApiConfig, 'appEnv' | 'gitCommitSha'>
> = (app, config, done) => {
  app.addHook('onResponse', (request, reply, next) => {
    const route = request.routeOptions.url;
    if (route !== '/health' && route !== '/ready') {
      // Who made the request (orgId, userId) is added to this record, as to
      // every other, by the logger from the request's own ids.
      const completion = {
        service: 'api',
        appEnv: config.appEnv,
        release: config.gitCommitSha,
        requestId: request.requestId,
        method: request.method,
        route,
        status: reply.statusCode,
        duration: reply.elapsedTime,
        // What it was answered with when that was an error: the public code,
        // what failed, and the sentence the client read -- a refusal's
        // reason, which its own debug line hides when deployed. Messages
        // never repeat what the client sent, so it is safe to keep.
        errorCode: request.errorAnswer?.code,
        errorName: request.errorAnswer?.name,
        errorMessage: request.errorAnswer?.message,
      };

      if (reply.statusCode >= 500) {
        app.log.error(completion, 'request completed');
      } else {
        app.log.info(completion, 'request completed');
      }
    }
    next();
  });
  done();
};

export const observabilityPlugin = fastifyPlugin(registerObservability, {
  name: 'observability',
});
