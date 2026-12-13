import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import {
  JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER,
  journeySourcePayloadCaptureRequestSchema,
  journeySourceReadHeadersSchema,
  journeySourceListQuerySchema,
  journeySourceSchema,
  publicErrorResponseSchema,
} from '@agentrail/contracts';

import {
  InvariantViolationError,
  ValidationError,
} from '../../errors/index.js';
import { organizationAdminContextOf } from '../../plugins/authentication.js';
import { correlationOf } from '../../plugins/request-context.js';
import {
  unknownSourceError,
  type AuthenticatedIngestSource,
  type JourneyIngestService,
} from './ingest-service.js';
import {
  journeyBrowserCallSchema,
  journeyBrowserPayloadCallSchema,
  journeyBrowserPayloadQuerySchema,
  journeyBrowserPayloadResultSchema,
  journeyBrowserResultSchema,
  journeyHashKeyReplacedSchema,
  journeyIngestRequestSchema,
  journeyIngestResultSchema,
  journeySourceCreateRequestSchema,
  journeySourceCreatedSchema,
  journeySourceListResponseSchema,
  journeySourceParamsSchema,
  journeySourceRevocationResponseSchema,
  withoutUnknownFields,
  workspaceParamsSchema,
} from './schema.js';
import type { IngestQuota } from './quota.js';
import type { JourneySourceService } from './service.js';
import { sourceForReader, sourcesForReader } from './source-reader.js';

/** Whether the request's reader opted in to a source's payload capture. */
function readsPayloadCapture(request: FastifyRequest): boolean {
  return request.headers[JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER] === 'true';
}

/**
 * A call carries as many events as its component has queued. Sixteen
 * megabytes is what the API's other machine-sent routes allow, and holds
 * several thousand events of the size the edge writes.
 */
const INGEST_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

const BEARER = /^Bearer (?<secret>\S+)$/u;

/**
 * A Self-Test run's token for the whole events call, where its events do not
 * carry their own. One that is not a token is left out like an unknown field:
 * it never costs the call its events.
 */

/**
 * A page sends at most 64 KiB in flight as it closes, and the script keeps
 * each call under 30 KB; twice that leaves room for any other sender.
 */
const BROWSER_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * A page sends one tool run's payload while it is open, apart from the
 * beacon's budget. Anyone can send with a public key, so a call is held to a
 * mebibyte, and its key is checked before any of it is read; the script
 * trims a call to fit.
 */
const BROWSER_PAYLOAD_BODY_LIMIT_BYTES = 1024 * 1024;

/**
 * Calls one address may send a minute. A page sends one every few seconds;
 * this leaves an office behind one address room, and stops a flood.
 */
const BROWSER_CALLS_PER_ADDRESS_PER_MINUTE = 1_200;

/**
 * 200 when the call is stored; 202 when queue-only capture (`clickhouse`
 * mode) accepted it for storage, with the same body.
 */
function answerStatus(source: AuthenticatedIngestSource): 200 | 202 {
  return source.pipelineMode === 'clickhouse' ? 202 : 200;
}

export interface JourneyIngestRoutesOptions {
  readonly ingest: JourneyIngestService;
  readonly checkQuota: IngestQuota;
  readonly schemas?: import('../../ports/capture-observer.js').CaptureSchemas;
  readonly sourcePolicy?: import('../../ports/capture-observer.js').OtlpSourcePolicy;
  readonly extraOtlpComponents?: ReadonlySet<string>;
  readonly collectOtlpSpanAttributes?: boolean;
}

/**
 * What a journey source calls. Outside `/v1`: machines send here, and the
 * public API description stays about what people and agents do.
 *
 * **Every route here requires a live source's secret**, checked by one
 * `onRequest` hook on this plugin, so a route added later cannot arrive
 * unauthenticated, and nobody's body is read before they have said who they
 * are. The source's row names the tenant; nothing in the body can.
 */
export const journeyIngestRoutes: FastifyPluginAsync<
  JourneyIngestRoutesOptions
> = (app, { ingest, checkQuota, schemas }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const sources = new WeakMap<FastifyRequest, AuthenticatedIngestSource>();

  app.addHook('onRequest', async (request) => {
    const secret = BEARER.exec(request.headers.authorization ?? '')?.groups
      ?.secret;
    const source =
      secret === undefined ? null : await ingest.authenticate(secret);
    // A browser source's key is public: it writes browser events through
    // its own route. System sources cannot post SDK events.
    if (
      source === null ||
      source.kind === 'browser' ||
      ![
        'node',
        'edge',
        'cloudflare_logs',
        'vercel_logs',
        'clickhouse',
      ].includes(source.kind)
    ) {
      request.log.warn(
        {
          reason:
            secret === undefined
              ? 'absent'
              : source === null
                ? 'unknown'
                : source.kind === 'browser'
                  ? 'browser_key'
                  : 'system_key',
        },
        'refused a call to the journey ingest routes',
      );
      throw unknownSourceError();
    }
    sources.set(request, source);
    const correlation = correlationOf(request);
    correlation.orgId = source.orgId;
    correlation.workspaceId = source.workspaceId;
  });

  function sourceOf(request: FastifyRequest): AuthenticatedIngestSource {
    const source = sources.get(request);
    if (source === undefined)
      throw new InvariantViolationError(
        'A journey ingest call was served without its source',
      );
    return source;
  }

  typed.post(
    '/ingest/events',
    {
      bodyLimit: INGEST_BODY_LIMIT_BYTES,
      schema: {
        body: withoutUnknownFields(
          schemas?.events ?? journeyIngestRequestSchema,
        ),
        response: {
          200: journeyIngestResultSchema,
          202: journeyIngestResultSchema,
          429: publicErrorResponseSchema,
          503: publicErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const source = sourceOf(request);
      const { call, unknownFields } = request.body;
      await checkQuota(source, call.events.length, reply);
      const result = await ingest.ingest(
        source,
        call,
        unknownFields,
        request.headers,
      );
      return reply.code(answerStatus(source)).send(result);
    },
  );

  return Promise.resolve();
};

/**
 * What the browser script calls. Outside `/v1`, as the other ingest routes
 * are, and apart from them: a beacon sets no header, so a page's call has
 * the source's public key in its body, read first under a small limit. One
 * tool run's payload, which a page sends while it is open, has its key in
 * the query instead, checked before the body is read, and a mebibyte at
 * most. A page on any customer's origin reads the answer, refusals included.
 *
 * Anything a public key sends is untrusted: the body's schema refuses a
 * browser event that names a principal, a registration or an address, and
 * the key must be a browser source's.
 */
export const journeyBrowserIngestRoutes: FastifyPluginAsync<
  JourneyIngestRoutesOptions
> = (app, { ingest, checkQuota, schemas }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const payloadSources = new WeakMap<
    FastifyRequest,
    AuthenticatedIngestSource
  >();

  // Read as the beacon sends it: JSON as text, so no preflight.
  app.removeContentTypeParser('text/plain');
  app.addContentTypeParser(
    'text/plain',
    { parseAs: 'string' },
    (_request, body: string, done) => {
      try {
        done(null, JSON.parse(body));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        done(new ValidationError('A browser call is JSON sent as text.'));
      }
    },
  );
  app.addHook('onSend', async (_request, reply) => {
    reply.header('access-control-allow-origin', '*');
    if (reply.hasHeader('retry-after'))
      reply.header('access-control-expose-headers', 'Retry-After');
  });
  app.addHook(
    'onRequest',
    app.rateLimit({
      max: BROWSER_CALLS_PER_ADDRESS_PER_MINUTE,
      timeWindow: '1 minute',
      keyGenerator: (request) => `journey-browser:${request.ip}`,
    }),
  );

  typed.post(
    '/ingest/browser',
    {
      bodyLimit: BROWSER_BODY_LIMIT_BYTES,
      schema: {
        body: withoutUnknownFields(
          schemas?.browser ?? journeyBrowserCallSchema,
        ),
        response: {
          200: schemas?.browserResult ?? journeyBrowserResultSchema,
          202: schemas?.browserResult ?? journeyBrowserResultSchema,
          429: publicErrorResponseSchema,
          503: publicErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const source = await ingest.authenticateBrowser(request.body.call.key);
      if (source === null) {
        request.log.warn(
          { reason: 'not_a_browser_key' },
          'refused a call to the browser ingest route',
        );
        throw unknownSourceError();
      }
      const correlation = correlationOf(request);
      correlation.orgId = source.orgId;
      correlation.workspaceId = source.workspaceId;
      const { call } = request.body;
      await checkQuota(
        source,
        call.events.length + call.behaviour.length + call.fingerprints.length,
        reply,
      );
      const result = await ingest.ingestBrowser(
        source,
        request.body.call,
        request.body.unknownFields,
        request.ip,
        {
          ja4: request.cloudFrontJa4,
          asn: request.cloudFrontAsn,
          country: request.cloudFrontCountry,
          userAgent: request.headers['user-agent'],
        },
      );
      return reply.code(answerStatus(source)).send(result);
    },
  );

  typed.post(
    '/ingest/browser/payloads',
    {
      bodyLimit: BROWSER_PAYLOAD_BODY_LIMIT_BYTES,
      // Before the body is read: an unknown key costs its sender nothing of
      // ours but this lookup.
      onRequest: async (request) => {
        const query = journeyBrowserPayloadQuerySchema.safeParse(request.query);
        const source = query.success
          ? await ingest.authenticateBrowser(query.data.key)
          : null;
        if (source === null) {
          request.log.warn(
            { reason: query.success ? 'not_a_browser_key' : 'absent' },
            'refused a call to the browser payload route',
          );
          throw unknownSourceError();
        }
        payloadSources.set(request, source);
        const correlation = correlationOf(request);
        correlation.orgId = source.orgId;
        correlation.workspaceId = source.workspaceId;
      },
      schema: {
        querystring: journeyBrowserPayloadQuerySchema,
        body: withoutUnknownFields(journeyBrowserPayloadCallSchema),
        response: {
          200: journeyBrowserPayloadResultSchema,
          202: journeyBrowserPayloadResultSchema,
          429: publicErrorResponseSchema,
          503: publicErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const source = payloadSources.get(request);
      if (source === undefined)
        throw new InvariantViolationError(
          'A browser payload call was served without its source',
        );
      await checkQuota(source, 1, reply);
      const result = await ingest.ingestBrowserPayload(
        source,
        request.body.call,
        request.body.unknownFields,
        request.ip,
        request.signal,
      );
      return reply.code(answerStatus(source)).send(result);
    },
  );

  return Promise.resolve();
};

export interface JourneySourceRoutesOptions {
  readonly sources: JourneySourceService;
}

/**
 * A workspace's journey sources: only a person, and an Admin. Their secrets
 * and the hash key are credentials no agent may receive, and an agent acting
 * for an Admin has the Admin's role.
 */
export const journeySourceRoutes: FastifyPluginAsync<
  JourneySourceRoutesOptions
> = (app, { sources }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const list = '/v1/workspaces/:workspaceId/journey-sources';
  const adminPeople = [app.requireOrganizationAdmin, app.requireHumanSession];

  typed.get(
    list,
    {
      preHandler: adminPeople,
      schema: {
        headers: journeySourceReadHeadersSchema,
        operationId: 'listJourneySources',
        summary:
          "List a workspace's journey sources, by their secrets' last characters",
        params: workspaceParamsSchema,
        querystring: journeySourceListQuerySchema,
        response: { 200: journeySourceListResponseSchema },
      },
    },
    async (request) =>
      sourcesForReader(
        await sources.list(
          organizationAdminContextOf(request),
          request.params.workspaceId,
          request.query,
        ),
        readsPayloadCapture(request),
      ),
  );

  typed.post(
    list,
    {
      preHandler: adminPeople,
      schema: {
        headers: journeySourceReadHeadersSchema,
        operationId: 'createJourneySource',
        summary: 'Create a journey source, its secret shown this once',
        params: workspaceParamsSchema,
        body: journeySourceCreateRequestSchema,
        response: { 201: journeySourceCreatedSchema },
      },
    },
    async (request, reply) => {
      const created = await sources.create(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      );
      return reply
        .code(201)
        .send(sourceForReader(created, readsPayloadCapture(request)));
    },
  );

  typed.delete(
    `${list}/:sourceId`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'revokeJourneySource',
        summary: 'Revoke a journey source',
        params: journeySourceParamsSchema,
        response: { 200: journeySourceRevocationResponseSchema },
      },
    },
    (request) =>
      sources.revoke(organizationAdminContextOf(request), request.params),
  );

  typed.put(
    `${list}/:sourceId/payload-capture`,
    {
      preHandler: adminPeople,
      schema: {
        headers: journeySourceReadHeadersSchema,
        operationId: 'setJourneySourcePayloadCapture',
        summary:
          "Turn keeping a journey source's captured MCP and WebMCP payloads on or off",
        params: journeySourceParamsSchema,
        body: journeySourcePayloadCaptureRequestSchema,
        response: { 200: journeySourceSchema },
      },
    },
    async (request) =>
      sourceForReader(
        await sources.setPayloadCapture(
          organizationAdminContextOf(request),
          request.params,
          request.body.payloadCapture,
        ),
        readsPayloadCapture(request),
      ),
  );

  typed.post(
    '/v1/workspaces/:workspaceId/journey-hash-key',
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'replaceJourneyHashKey',
        summary:
          "Replace a workspace's journey hash key, the old one forgotten",
        params: workspaceParamsSchema,
        response: { 201: journeyHashKeyReplacedSchema },
      },
    },
    async (request, reply) => {
      const replaced = await sources.replaceHashKey(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      );
      return reply.code(201).send(replaced);
    },
  );

  return Promise.resolve();
};

export interface BrowserScriptRoutesOptions {
  /** `agentrail.js`, read when the API started. */
  readonly script: string;
}

/**
 * The browser script's file, for the tag a site pastes. Any page loads it,
 * from any origin; a release reaches pages within five minutes.
 */
export const browserScriptRoutes: FastifyPluginAsync<
  BrowserScriptRoutesOptions
> = (app, { script }) => {
  app.get('/agentrail.js', { schema: { hide: true } }, (_request, reply) =>
    reply
      .header('content-type', 'text/javascript; charset=utf-8')
      .header('cache-control', 'public, max-age=300')
      .header('cross-origin-resource-policy', 'cross-origin')
      .send(script),
  );

  return Promise.resolve();
};
