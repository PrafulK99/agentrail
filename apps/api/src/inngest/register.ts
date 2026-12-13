import { Readable } from 'node:stream';

import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import {
  InngestCommHandler,
  type Inngest,
  type InngestFunction,
} from 'inngest';
import type { Logger } from 'pino';

const SERVE_PATH = '/api/inngest';
const INNGEST_RUN_STATE_LIMIT_BYTES = 32 * 1024 * 1024;

type ServeRequest = FastifyRequest<{
  Querystring: Record<string, string | undefined>;
}>;

/**
 * The SDK's own Fastify handler, `inngest/fastify`, with one addition: it
 * streams. A step's answer starts at once and the SDK writes a space every
 * three seconds until the step ends, then its usual JSON, which carries the
 * step's status. Without that, a step that sends nothing for the load
 * balancer's idle timeout (360 s) is cut, Inngest retries it while the first
 * attempt keeps running, and two attempts do the same work at once. The
 * worker target group gives active streams up to 600 s to finish when ECS
 * retires a task. The SDK's adapter defines no streaming answer,
 * so this one is built on its public `InngestCommHandler`, as its Express and
 * Node adapters are.
 */
function streamingServeHandler(
  client: Inngest,
  functions: InngestFunction.Like[],
) {
  return new InngestCommHandler({
    frameworkName: 'fastify',
    client,
    functions,
    servePath: SERVE_PATH,
    streaming: true,
    handler: (request: ServeRequest, reply: FastifyReply) => ({
      body: () => request.body,
      headers: (key: string) => {
        const header = request.headers[key];
        return Array.isArray(header) ? header[0] : header;
      },
      method: () => request.method,
      url: () => {
        const hostname = request.headers.host;
        const protocol = hostname?.includes('://')
          ? ''
          : `${request.protocol}://`;
        return new URL(request.url, `${protocol}${hostname ?? ''}`);
      },
      queryString: (key: string) => request.query[key],
      transformResponse: ({ body, status, headers }) =>
        reply.code(status).headers(headers).send(body),
      transformStreamingResponse: ({ body, status, headers }) =>
        reply.code(status).headers(headers).send(Readable.fromWeb(body)),
    }),
  }).createHandler();
}

export async function registerInngest(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression<RawServerDefault>,
    RawReplyDefaultExpression<RawServerDefault>,
    Logger
  >,
  client: Inngest,
  functions: InngestFunction.Like[],
): Promise<void> {
  await app.register((scope, _options, done) => {
    // The SDK reads a text body as JSON, and an empty one as no body. Read
    // that way here first, a text body that is not JSON is refused as the
    // client's mistake instead of failing inside the SDK as ours.
    const jsonParser = scope.getDefaultJsonParser('error', 'error');
    scope.removeContentTypeParser('text/plain');
    scope.addContentTypeParser(
      'text/plain',
      { parseAs: 'string' },
      (request, body, done) => {
        const text = body.toString();
        if (text === '') {
          done(null, '');
          return;
        }
        // It answers through `done`, never through what it returns.
        void jsonParser(request, text, done);
      },
    );
    scope.route<{ Querystring: Record<string, string | undefined> }>({
      method: ['GET', 'POST', 'PUT'],
      url: SERVE_PATH,
      // Inngest sends the run's step state in the body, up to its 32 MiB
      // run-state limit (https://www.inngest.com/docs/usage-limits/inngest,
      // read 2026-11-08, which says to let the body parser take it).
      bodyLimit: INNGEST_RUN_STATE_LIMIT_BYTES,
      handler: streamingServeHandler(client, functions),
    });
    done();
  });
}
