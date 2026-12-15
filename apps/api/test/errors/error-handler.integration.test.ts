import { once } from 'node:events';
import { createConnection } from 'node:net';
import type { DatabaseRuntime } from '@agentrail/db';
import { publicErrorResponseSchema } from '@agentrail/contracts';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildApp } from '../../src/app.js';
import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import {
  createRequestId,
  requestContextPlugin,
} from '../../src/plugins/request-context.js';
import { requestTextPlugin } from '../../src/plugins/request-text.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import type { ApiConfig } from '../../src/plugins/config.js';

function database(): DatabaseRuntime {
  return {
    db: {} as DatabaseRuntime['db'],
    poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
    close: () => Promise.resolve(),
  };
}

function config(appEnv: ApiConfig['appEnv'] = 'test'): ApiConfig {
  return {
    appEnv,
    host: '0.0.0.0',
    port: 3001,
    corsAllowedOrigins: ['http://localhost:3000'],
    database: {
      connectionString: 'postgresql://argus:argus@localhost:5432/argus',
      maxConnections: 5,
      connectionTimeoutMs: 5000,
      idleTimeoutMs: 30000,
    },
  };
}

describe('root error boundary', () => {
  it('returns a safe not-found envelope for an address with no route', async () => {
    const app = await buildApp({ config: config(), database: database() });

    const response = await app.inject({ method: 'GET', url: '/missing' });

    expect(response.statusCode).toBe(404);
    expect(publicErrorResponseSchema.parse(response.json())).toEqual({
      code: 'NOT_FOUND',
      message:
        'There is nothing at this address. Check the method and the path.',
      requestId: response.headers['x-request-id'],
    });
    await app.close();
  });
});

describe('a request body the API cannot read', () => {
  it.each([
    {
      case: 'its own aborted body',
      pendingFailure: false,
      status: 400,
      code: 'VALIDATION_ERROR',
    },
    {
      case: 'an independent failure after a disconnect',
      pendingFailure: true,
      status: 500,
      code: 'INTERNAL_ERROR',
    },
  ])(
    'classifies $case and keeps serving',
    async ({ pendingFailure, status, code }) => {
      // Fails if the body's own reset is reported, or a pending operation's
      // distinct reset is hidden after the client disconnects. Inspect the
      // answer as Fastify sends it: the peer is already gone in both cases.
      const { telemetry, captured } = recordingTelemetry();
      const app = await buildApp({
        config: config(),
        database: database(),
        telemetry,
      });
      const bodyStarted = Promise.withResolvers<void>();
      const failure = Object.assign(
        new Error('authentication connection reset'),
        { code: 'ECONNRESET' },
      );
      const answered = Promise.withResolvers<{
        status: number;
        aborted: boolean;
        payload: unknown;
      }>();
      let handled = false;
      app.addHook('onRequest', async (request) => {
        if (pendingFailure && request.url === '/test/body') {
          const aborted = once(request.raw, 'error');
          bodyStarted.resolve();
          await aborted;
          throw failure;
        }
      });
      app.addHook('preParsing', (_request, _reply, payload, done) => {
        payload.once('data', () => bodyStarted.resolve());
        done(null, payload);
      });
      app.addHook('onSend', (request, reply, payload, done) => {
        if (request.raw.readableAborted) {
          answered.resolve({
            status: reply.statusCode,
            aborted: request.raw.readableAborted,
            payload: JSON.parse(String(payload)),
          });
        }
        done(null, payload);
      });
      app.post('/test/body', () => {
        handled = true;
        return { ok: true };
      });
      const origin = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
      const client = createConnection({
        host: origin.hostname,
        port: Number(origin.port),
      });
      const socketFailure = Promise.withResolvers<never>();
      client.on('error', socketFailure.reject);
      try {
        client.write(
          'POST /test/body HTTP/1.1\r\nHost: localhost\r\nContent-Type: text/plain\r\nContent-Length: 100\r\n\r\n{"partial":',
        );
        await Promise.race([bodyStarted.promise, socketFailure.promise]);
        client.destroy();
        const response = await Promise.race([
          answered.promise,
          socketFailure.promise,
        ]);

        expect(response.aborted).toBe(true);
        expect(response.status).toBe(status);
        expect(publicErrorResponseSchema.parse(response.payload).code).toBe(
          code,
        );
        expect(handled).toBe(false);
        expect(captured).toEqual(pendingFailure ? [failure] : []);
        const next = await app.inject({
          method: 'POST',
          url: '/test/body?next',
          payload: {},
        });
        expect(next.statusCode).toBe(200);
        expect(next.json()).toEqual({ ok: true });
      } finally {
        client.destroy();
        await app.close();
      }
    },
  );

  // The client's mistake, not an incident: answered like any other invalid
  // request and kept out of the error tracker. Fastify raises these before a
  // route runs, so every route is answered the same way.
  it.each([
    {
      case: 'an empty body sent as JSON',
      method: 'POST' as const,
      headers: { 'content-type': 'application/json' },
      message:
        "Body cannot be empty when content-type is set to 'application/json'",
    },
    {
      case: 'an empty body sent as JSON on a DELETE',
      method: 'DELETE' as const,
      headers: { 'content-type': 'application/json' },
      message:
        "Body cannot be empty when content-type is set to 'application/json'",
    },
    {
      case: 'malformed JSON',
      method: 'POST' as const,
      headers: { 'content-type': 'application/json' },
      payload: '{bad',
      message:
        "Body is not valid JSON but content-type is set to 'application/json'",
    },
    {
      case: 'a content type the API does not read',
      method: 'POST' as const,
      headers: { 'content-type': 'application/xml' },
      payload: '<a/>',
      message: 'Unsupported Media Type',
    },
    {
      case: 'a content-length that does not match the body',
      method: 'POST' as const,
      headers: { 'content-type': 'application/json', 'content-length': '5' },
      payload: '{"a":1}',
      message: 'Request body size did not match Content-Length',
    },
  ])('answers $case with 400 and reports nothing', async (request) => {
    const captured: unknown[] = [];
    const telemetry: Telemetry = {
      captureException: (error) => {
        captured.push(error);
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    };
    const app = await buildApp({
      config: config(),
      database: database(),
      telemetry,
    });
    app.post('/test/body', () => ({ ok: true }));
    app.delete('/test/body', () => ({ ok: true }));

    const { message, ...sent } = request;
    const response = await app.inject({ url: '/test/body', ...sent });

    expect(response.statusCode).toBe(400);
    // Fastify's own words: they say what is wrong with the request.
    expect(publicErrorResponseSchema.parse(response.json())).toEqual({
      code: 'VALIDATION_ERROR',
      message,
      requestId: response.headers['x-request-id'],
    });
    expect(captured).toEqual([]);
    await app.close();
  });
});

function recordingTelemetry(): { telemetry: Telemetry; captured: unknown[] } {
  const captured: unknown[] = [];
  return {
    telemetry: {
      captureException: (error) => {
        captured.push(error);
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    },
    captured,
  };
}

describe('a request its schema refuses', () => {
  // Each field the schema refused, and what it requires, never the value
  // sent: the person or agent can fix it from the answer alone.
  it('names each field and what it requires', async () => {
    const app = await buildApp({ config: config(), database: database() });
    app.post(
      '/test/schema',
      {
        schema: {
          body: z.object({
            name: z.string(),
            role: z.enum(['admin', 'member']),
          }),
        },
      },
      () => ({ ok: true }),
    );

    const response = await app.inject({
      method: 'POST',
      url: '/test/schema',
      payload: { role: 'owner' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ message: string }>().message).toBe(
      'name: Invalid input: expected string, received undefined; role: Invalid option: expected one of "admin"|"member".',
    );
    await app.close();
  });

  // A key the request should not have is the client's own text, and the
  // message is logged, so it is refused without its name.
  it('refuses an unknown field without repeating its name', async () => {
    const app = await buildApp({ config: config(), database: database() });
    app.post(
      '/test/strict',
      { schema: { body: z.strictObject({ name: z.string() }) } },
      () => ({ ok: true }),
    );

    const response = await app.inject({
      method: 'POST',
      url: '/test/strict',
      payload: { name: 'Pricing', 'private-note-for-me': 1 },
    });

    expect(response.statusCode).toBe(400);
    const { message } = response.json<{ message: string }>();
    expect(message).toBe('body: Remove the fields this request does not take.');
    expect(message).not.toContain('private-note');
    await app.close();
  });
});

describe('a URL Fastify cannot route', () => {
  // Fastify refuses these before any hook runs and would answer with its own
  // body; they are answered in the API's envelope like every other request.
  it.each([
    { case: 'a malformed percent-encoding', url: '/test/%E0%A4%A' },
    { case: 'an overlong path parameter', url: `/test/${'a'.repeat(101)}` },
  ])('answers $case with 400 in the envelope', async ({ url }) => {
    const { telemetry, captured } = recordingTelemetry();
    const app = await buildApp({
      config: config(),
      database: database(),
      telemetry,
    });
    app.get('/test/:id', () => ({ ok: true }));

    const response = await app.inject({ method: 'GET', url });

    expect(response.statusCode).toBe(400);
    expect(publicErrorResponseSchema.parse(response.json())).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'This address is not a valid URL. Check it and try again.',
      requestId: response.headers['x-request-id'],
    });
    expect(captured).toEqual([]);
    await app.close();
  });
});

describe('the background-job endpoint', () => {
  // Its SDK reads a text body as JSON; one that is not JSON is the sender's
  // mistake, not an error inside the SDK.
  it('answers a text body that is not JSON with 400 and reports nothing', async () => {
    const { telemetry, captured } = recordingTelemetry();
    const app = await buildApp({
      config: config(),
      database: database(),
      telemetry,
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/inngest',
      headers: { 'content-type': 'text/plain' },
      payload: 'not json',
    });

    expect(response.statusCode).toBe(400);
    expect(publicErrorResponseSchema.parse(response.json())).toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(captured).toEqual([]);
    await app.close();
  });

  // Inngest sends a run's whole step state in the request body, up to its
  // 32 MiB run-state limit. Measured 2026-11-08: context.dev's research
  // extraction run's calls were refused 672 times under Fastify's 1 MiB
  // default, and the run failed.
  it('takes a run whose step state is larger than 1 MiB', async () => {
    const app = await buildApp({
      config: config(),
      database: database(),
      telemetry: recordingTelemetry().telemetry,
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/inngest',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ steps: { a: 'x'.repeat(2 * 1024 * 1024) } }),
    });

    // Fails if someone drops the route's body limit back to the default.
    expect(response.statusCode).not.toBe(413);
    await app.close();
  });
});

describe('request text', () => {
  async function appWithTextRoutes(telemetry: Telemetry) {
    const app = Fastify({ genReqId: createRequestId });
    await app.register(requestContextPlugin);
    await app.register(errorHandlerPlugin, { telemetry });
    await app.register(requestTextPlugin);
    app.post('/v1/test', () => ({ ok: true }));
    app.get('/v1/test', () => ({ ok: true }));
    app.post('/internal/test', () => ({ ok: true }));
    return app;
  }

  // PostgreSQL cannot store the NUL character; a client sending one is
  // answered as an invalid request before any route reads it.
  it.each([
    {
      case: 'a body',
      request: {
        method: 'POST' as const,
        url: '/v1/test',
        payload: { name: 'a\u0000b' },
      },
    },
    {
      case: 'a key in a body',
      request: {
        method: 'POST' as const,
        url: '/v1/test',
        payload: { ['a\u0000b']: 'name' },
      },
    },
    {
      case: 'a query string',
      request: { method: 'GET' as const, url: '/v1/test?q=a%00b' },
    },
  ])('refuses the NUL character in $case', async ({ request }) => {
    const { telemetry, captured } = recordingTelemetry();
    const app = await appWithTextRoutes(telemetry);

    const response = await app.inject(request);

    expect(response.statusCode).toBe(400);
    expect(publicErrorResponseSchema.parse(response.json())).toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(captured).toEqual([]);
    await app.close();
  });

  // A lone surrogate is as unstorable as a NUL: `jsonb` refuses it and a text
  // column silently keeps U+FFFD. One guard reads every ordinary route.
  it.each([
    { case: 'a body', payload: { name: { nested: ['a\ud83d'] } } },
    { case: 'a key in a body', payload: { ['\udc00a']: 'name' } },
  ])('refuses half a surrogate pair in $case', async ({ payload }) => {
    const { telemetry, captured } = recordingTelemetry();
    const app = await appWithTextRoutes(telemetry);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/test',
      payload,
    });

    expect(response.statusCode).toBe(400);
    expect(publicErrorResponseSchema.parse(response.json())).toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(captured).toEqual([]);
    await app.close();
  });

  it('takes a whole character written as a surrogate pair', async () => {
    const { telemetry } = recordingTelemetry();
    const app = await appWithTextRoutes(telemetry);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/test',
      payload: { name: '\ud83d\ude00' },
    });

    expect(response.statusCode, response.body).toBe(200);
    await app.close();
  });

  // Any body the size limit lets through is read without running out of
  // stack, however deeply it nests.
  it('reads a deeply nested body as the client sent it', async () => {
    const { telemetry, captured } = recordingTelemetry();
    const app = await appWithTextRoutes(telemetry);
    const depth = 200_000;

    const response = await app.inject({
      method: 'POST',
      url: '/v1/test',
      headers: { 'content-type': 'application/json' },
      payload: `${'['.repeat(depth)}"a\\u0000b"${']'.repeat(depth)}`,
    });

    expect(response.statusCode).toBe(400);
    expect(captured).toEqual([]);
    await app.close();
  });

  // What the runner and the worker send is the API's own: a NUL there is a
  // bug of ours, left to fail as one rather than refused as the client's.
  it('leaves the runner and worker routes to their own handling', async () => {
    const { telemetry } = recordingTelemetry();
    const app = await appWithTextRoutes(telemetry);

    const response = await app.inject({
      method: 'POST',
      url: '/internal/test',
      payload: { name: 'a\u0000b' },
    });

    expect(response.statusCode).toBe(200);
    await app.close();
  });
});
