import type { FastifyPluginCallback } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * The route streams a file of any size. It is held to progress rather
     * than to a total: see the plugin below.
     */
    download?: true;
    /**
     * The route's own deadline, for a route whose work is measured to take
     * longer than an ordinary one: the persona's reply waits on a model.
     */
    deadlineMs?: number;
  }
}

export const ORDINARY_ROUTE_DEADLINE_MS = 60_000;

interface OrdinaryRouteDeadlineOptions {
  deadlineMs?: number;
}

const registerOrdinaryRouteDeadline: FastifyPluginCallback<
  OrdinaryRouteDeadlineOptions
> = (app, { deadlineMs = ORDINARY_ROUTE_DEADLINE_MS }, done) => {
  // A whole-response deadline on a download is a cap on its size: whatever
  // the client can take in that time. It fires while the body is streaming,
  // when the only answer left is to cut the connection. So a download gets
  // the same interval as an inactivity limit instead -- the socket closes
  // once nothing has moved on it for that long -- and a slow download that
  // keeps moving finishes.
  app.addHook('onRoute', (routeOptions) => {
    if (routeOptions.config?.download) return;
    routeOptions.handlerTimeout = routeOptions.config?.deadlineMs ?? deadlineMs;
  });
  app.addHook('onRequest', (request, reply, hookDone) => {
    if (request.routeOptions.config.download) {
      reply.raw.setTimeout(deadlineMs, () => reply.raw.destroy());
    }
    hookDone();
  });
  done();
};

export const ordinaryRouteDeadlinePlugin = fastifyPlugin(
  registerOrdinaryRouteDeadline,
  { name: 'ordinary-route-deadline' },
);
