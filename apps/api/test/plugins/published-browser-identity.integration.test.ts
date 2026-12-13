import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';

import { linkJourneys } from '@agentrail/journey-linker';
import {
  SESSION_IDENTIFIED,
  linkageEventSchema,
} from '@agentrail/capture-schema';
import { start } from 'agentrail-browser';
import { keyedHash } from 'agentrail-core';
import { expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const WEB = 'http://localhost:3000';
const API = 'https://api.agentrail.test';
const AUTHORIZATION = { authorization: 'Bearer browser-test' };

interface Page {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  close(): void;
}

// Keep the API in Node; only the SDK gets a DOM. The API intentionally has
// no DOM globals in its TypeScript build, so describe the surface we use.
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => { window: Page };
};

// Fails if the recorder stops preserving the SDK's parent span, or a package
// update sends a trace header unrelated to the client span it records. Both
// lose the persisted ancestry by which the page acquires its signed-in user.
it('links published browser calls to the authenticated identity and deduplicates their delivery', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const graph = await insertActiveOrganizationGraph(runtime.db);
    const user = graph.user.external_auth_id;
    const externalAuthOrgId = graph.organization.external_auth_id;
    if (externalAuthOrgId === null)
      throw new Error('Expected active organization');
    const config: ApiConfig = {
      appEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      corsAllowedOrigins: [WEB],
      database: {
        connectionString: 'postgresql://unused',
        maxConnections: 1,
        connectionTimeoutMs: 1_000,
        idleTimeoutMs: 1_000,
      },
    };
    const authTenant = {
      accessTokenVerifier: {
        verifyAccessToken: () =>
          Promise.resolve({
            mode: 'direct_user' as const,
            caller: { type: 'user' as const, externalAuthUserId: user },
            authority: { externalAuthUserId: user },
            externalAuthOrgId,
            externalAuthSessionId: 'published-browser-session',
            tokenId: 'published-browser-token',
            issuedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          }),
      },
      externalAuth: createExternalAuthStub(),
    };
    await using resources = new AsyncDisposableStack();
    const collector = await buildApp({
      config,
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant,
    });
    resources.defer(() => collector.close());
    await collector.listen({ host: '127.0.0.1', port: 0 });
    const { port } = collector.server.address() as AddressInfo;
    const endpoint = `http://127.0.0.1:${String(port)}`;
    const source = async (kind: 'browser' | 'node') => {
      const response = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: AUTHORIZATION,
        payload: { kind, label: kind },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ secret: string; hashKey: string }>();
    };
    const browserSource = await source('browser');
    const nodeSource = await source('node');
    const api = await buildApp({
      config: {
        ...config,
        journeyRecorder: {
          endpoint,
          secret: nodeSource.secret,
          hashKey: nodeSource.hashKey,
          firstPartySecret: 'published-browser-test-first-party',
        },
      },
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant,
    });
    resources.defer(() => api.close());
    const { window: page } = new JSDOM('', { url: WEB });
    resources.defer(() => page.close());
    // jsdom has no navigation/resource timing API; Node's real clock supplies
    // it with an empty navigation timeline, as on a page without that entry.
    Object.defineProperty(page, 'performance', { value: performance });
    const bodies: string[] = [];
    const deliveries: Promise<number>[] = [];
    const deliver = async (body: string) => {
      const response = await collector.inject({
        method: 'POST',
        url: '/ingest/browser',
        headers: { origin: WEB, 'content-type': 'text/plain;charset=UTF-8' },
        payload: body,
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.statusCode;
    };
    page.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === `${endpoint}/ingest/browser`) {
        if (typeof init?.body !== 'string')
          throw new Error('Expected SDK JSON');
        bodies.push(init.body);
        const delivery = deliver(init.body);
        deliveries.push(delivery);
        return new Response(null, { status: await delivery });
      }
      // The browser supplies Origin; all trace headers come from the SDK.
      const response = await api.inject({
        method: 'GET',
        url: new URL(url).pathname,
        headers: {
          ...Object.fromEntries(new Headers(init?.headers)),
          host: new URL(API).host,
          origin: WEB,
        },
      });
      return new Response(response.body, { status: response.statusCode });
    };
    const sdk = start({
      key: browserSource.secret,
      collector: `${endpoint}/ingest/browser`,
      firstParty: [API],
      window: page,
    });
    resources.defer(() => sdk.stop());
    await sdk.ready;
    const response = await page.fetch(
      `${API}/v1/workspaces/${graph.workspace.id}/journey-sources`,
      {
        headers: AUTHORIZATION,
      },
    );
    expect(response.status).toBe(200);
    sdk.stop();
    await Promise.all(deliveries);
    // A network retry must preserve exactly the same events and ancestry.
    await Promise.all(bodies.map(deliver));
    // Flush the recorder before reading rows; scope exit also cleans up failed setup.
    await resources.disposeAsync();

    const rows = await runtime.db
      .selectFrom('journey_events')
      .select('event')
      .where('org_id', '=', graph.organization.id)
      .where('workspace_id', '=', graph.workspace.id)
      .execute();
    const events = rows.map(({ event }) => linkageEventSchema.parse(event));
    expect(events).toHaveLength(3);
    const client = events.find((event) => event.kind === 'http.client');
    const identity = events.find((event) => event.kind === SESSION_IDENTIFIED);
    expect(identity).toMatchObject({
      principal: {
        kind: 'user',
        id: await keyedHash(nodeSource.hashKey, user),
      },
      span: {
        traceId: client?.span?.traceId,
        parentSpanId: client?.span?.spanId,
      },
    });
    const linked = linkJourneys({
      tenant: graph.workspace.id,
      events,
    });
    expect(linked.journeys).toHaveLength(1);
    expect(
      linked.links.filter(
        (edge) => edge.status === 'active' && edge.rule === 'trace',
      ),
    ).toHaveLength(2);
  });
});
