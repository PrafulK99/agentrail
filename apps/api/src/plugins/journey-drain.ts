import type { FastifyInstance, FastifyRequest } from 'fastify';
import ipaddr from 'ipaddr.js';

const CAPTURE_PATHS = new Set([
  '/ingest/events',
  '/ingest/otlp/v1/traces',
  '/ingest/otlp/v1/logs',
]);

function ownCapture(request: FastifyRequest): boolean {
  const address = request.raw.socket.remoteAddress;
  return (
    request.method === 'POST' &&
    CAPTURE_PATHS.has(new URL(request.url, 'http://localhost').pathname) &&
    address !== undefined &&
    ipaddr.process(address).range() === 'loopback'
  );
}

/** Keep the loopback collector available until requests and their exporters drain.
 * The real ingest routes still authenticate each source. Forwarded IP headers
 * cannot grant access to this shutdown exception. */
export function installJourneyDrain(
  app: Pick<FastifyInstance, 'addHook'>,
  stopCapture: () => Promise<void>,
): WeakSet<FastifyRequest> {
  const refused = new WeakSet<FastifyRequest>();
  const drained = Promise.withResolvers<void>();
  let closing = false;
  let active = 0;
  app.addHook('onRequest', (request, reply, done) => {
    if (ownCapture(request)) {
      done();
      return;
    }
    if (closing) {
      refused.add(request);
      // Preserve Fastify's ordinary closing response while its automatic
      // fast path is disabled to let authenticated loopback exports finish.
      void reply.code(503).header('connection', 'close').send({
        error: 'Service Unavailable',
        message: 'Service Unavailable',
        statusCode: 503,
      });
      return;
    }
    active += 1;
    reply.raw.once('close', () => {
      active -= 1;
      if (closing && active === 0) drained.resolve();
    });
    done();
  });
  app.addHook('preClose', async () => {
    closing = true;
    if (active > 0) await drained.promise;
    await stopCapture();
  });
  return refused;
}
