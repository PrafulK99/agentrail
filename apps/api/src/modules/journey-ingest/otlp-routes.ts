import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

import { DatabaseUnavailableError } from '@agentrail/db';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

import {
  decodeOtlp,
  encodeOtlpError,
  encodeOtlpResponse,
  OtlpDecodingError,
  type OtlpEncoding,
} from '../../adapters/otlp/codec.js';
import {
  ApplicationError,
  ConflictError,
  InvariantViolationError,
  PayloadTooLargeError,
  translateDatabaseError,
  ValidationError,
} from '../../errors/index.js';
import { correlationOf } from '../../plugins/request-context.js';
import {
  unknownSourceError,
  type AuthenticatedIngestSource,
} from './ingest-service.js';
import { normalizeOtlp } from './otlp-normalize.js';
import type { NormalizedTelemetryBatch } from './otlp-schema.js';
import type { JourneyIngestRoutesOptions } from './routes.js';

const BODY_LIMIT = 16 * 1024 * 1024;
const unzip = promisify(gunzip);
const BEARER = /^Bearer (?<secret>\S+)$/u;
function encodingOf(request: FastifyRequest): OtlpEncoding {
  return request.headers['content-type']?.split(';', 1)[0]?.trim() ===
    'application/x-protobuf'
    ? 'protobuf'
    : 'json';
}

function contentTypeOf(encoding: OtlpEncoding): string {
  return encoding === 'protobuf'
    ? 'application/x-protobuf'
    : 'application/json';
}

async function bodyOf(request: FastifyRequest, bytes: Buffer): Promise<Buffer> {
  const compression = request.headers['content-encoding'];
  if (compression === undefined || compression === 'identity') return bytes;
  if (compression !== 'gzip')
    throw new ValidationError(
      'Send an uncompressed or gzip-compressed OTLP export.',
    );
  try {
    return await unzip(bytes, { maxOutputLength: BODY_LIMIT });
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE')
        throw new PayloadTooLargeError({ cause: error });
      if (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR')
        throw new ValidationError(
          'The OTLP export is not valid gzip data. Send a valid gzip stream.',
          { cause: error },
        );
    }
    throw error;
  }
}

/** A machine-only OTLP protocol boundary, separate from normal API envelopes. */
export const journeyOtlpRoutes: FastifyPluginAsync<
  JourneyIngestRoutesOptions
> = (
  app,
  {
    ingest,
    checkQuota,
    sourcePolicy,
    extraOtlpComponents,
    collectOtlpSpanAttributes,
  },
) => {
  const sources = new WeakMap<FastifyRequest, AuthenticatedIngestSource>();
  const messages = new WeakMap<FastifyRequest, string>();
  const unavailable = new WeakSet<FastifyRequest>();
  const parentErrorHandler = app.errorHandler;

  app.addHook('onRequest', async (request) => {
    const secret = BEARER.exec(request.headers.authorization ?? '')?.groups
      ?.secret;
    const source =
      secret === undefined ? null : await ingest.authenticate(secret);
    if (
      source === null ||
      (source.kind !== 'node' && !sourcePolicy?.accepts(source.kind))
    )
      throw unknownSourceError();
    sources.set(request, source);
    const correlation = correlationOf(request);
    correlation.orgId = source.orgId;
    correlation.workspaceId = source.workspaceId;
  });

  app.setErrorHandler((error, request, reply) => {
    let adapted = translateDatabaseError(error);
    if (adapted instanceof DatabaseUnavailableError) unavailable.add(request);
    if (error instanceof ConflictError)
      adapted = new ValidationError(error.message, { cause: error });
    else if (error instanceof ZodError || error instanceof OtlpDecodingError)
      adapted = new ValidationError(
        'The OTLP export does not match the telemetry contract. Send a valid export.',
        { cause: error },
      );
    if (adapted instanceof ApplicationError)
      messages.set(request, adapted.message);
    // Preserve the API's completion record and single failure report.
    // The scoped onSend hook changes only the response's wire representation.
    return parentErrorHandler.call(app, adapted, request, reply);
  });

  app.addHook('onSend', (request, reply, payload, done) => {
    if (reply.statusCode < 400) {
      done(null, payload);
      return;
    }
    const encoding = encodingOf(request);
    // OTLP retries 503, while the normal API represents unavailability as 500.
    if (reply.statusCode === 500 && unavailable.has(request)) reply.code(503);
    const message =
      messages.get(request) ??
      (reply.statusCode >= 500
        ? 'Something went wrong on our side. Try again in a moment.'
        : 'The OTLP export was refused. Check the request format.');
    reply.removeHeader('content-length');
    reply.type(contentTypeOf(encoding));
    done(null, Buffer.from(encodeOtlpError(encoding, message)));
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser<Buffer>(
    ['application/json', 'application/x-protobuf'],
    { parseAs: 'buffer', bodyLimit: BODY_LIMIT },
    async (request: FastifyRequest, bytes: Buffer) => {
      const signal =
        request.routeOptions.url === '/ingest/otlp/v1/logs' ? 'logs' : 'traces';
      return normalizeOtlp(
        decodeOtlp(signal, encodingOf(request), await bodyOf(request, bytes)),
        {
          ...(extraOtlpComponents === undefined
            ? {}
            : { extraBackendComponents: extraOtlpComponents }),
          ...(collectOtlpSpanAttributes === true
            ? { collectSpanAttributes: true }
            : {}),
        },
      );
    },
  );

  for (const signal of ['traces', 'logs'] as const) {
    app.post<{ Body: NormalizedTelemetryBatch }>(
      `/ingest/otlp/v1/${signal}`,
      { bodyLimit: BODY_LIMIT },
      async (request, reply) => {
        const source = sources.get(request);
        if (source === undefined)
          throw new InvariantViolationError(
            'An OTLP request was served without its resolved source.',
          );
        sourcePolicy?.validate(source.kind, request.body);
        await checkQuota(
          source,
          request.body.spans.length + request.body.logs.length,
          reply,
        );
        await ingest.ingestOtlp(source, request.body, request.signal);
        const encoding = encodingOf(request);
        return reply
          .type(contentTypeOf(encoding))
          .send(Buffer.from(encodeOtlpResponse(signal, encoding)));
      },
    );
  }
  return Promise.resolve();
};
