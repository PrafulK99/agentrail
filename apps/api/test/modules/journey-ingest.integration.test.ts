import {
  JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER,
  journeySourceCreatedSchema,
  journeySourceSchema,
} from '@agentrail/contracts';
import { sql, type DatabaseRuntime } from '@agentrail/db';
import {
  ingestEventSchema,
  linkageEventSchema,
  type FrameBatch,
} from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { AuthenticationError } from '../../src/errors/index.js';
import { createJourneyIngestService } from '../../src/modules/journey-ingest/ingest-service.js';
import {
  EVENT_ID_MAX_LENGTH,
  journeyIngestRequestSchema,
} from '../../src/modules/journey-ingest/schema.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { pipelineModeCaptureRouting } from '../../src/adapters/raw-store/capture-routing.js';

const NOW = new Date('2026-10-24T12:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const COMPONENT = {
  name: '@agentrail/edge',
  version: '0.1.0',
  surfaces: ['edge'],
  hashKeyId: '0123456789abcdef',
} as const;

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

function principalOf(graph: Graph): AuthenticatedPrincipal {
  const userExternalAuthId = graph.user.external_auth_id;
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: userExternalAuthId },
    authority: { externalAuthUserId: userExternalAuthId },
    externalAuthOrgId: graph.organization.external_auth_id!,
    externalAuthSessionId: 'session-journey-ingest-test',
    tokenId: 'token-journey-ingest-test',
    issuedAt: new Date('2026-10-24T11:00:00.000Z'),
    expiresAt: new Date('2026-10-24T13:00:00.000Z'),
  };
}

const AGENT_REGISTRATION = 'agent-registration-journey-sources';

/** A claimed agent acting for this graph's Admin. */
function agentOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: AGENT_REGISTRATION },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id!,
    scopes: ['product:access'],
    tokenId: 'agent-token-journey-sources',
    issuedAt: new Date('2026-10-24T11:00:00.000Z'),
    expiresAt: new Date('2026-10-24T13:00:00.000Z'),
  };
}

function graph(runtime: DatabaseRuntime, name: string) {
  return insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: `external-journey-ingest-${name}`,
    orgExternalAuthId: `external-journey-ingest-${name}-org`,
  });
}

/**
 * One request our edge saw, `at` ms after NOW, as it sends it: no tenant, no
 * receive time.
 */
function edgeEvent(id: string, at: number) {
  const start = NOW.getTime() + at;
  return {
    schemaVersion: 1,
    id,
    surface: 'edge',
    kind: 'http.request',
    start,
    end: start + 12.5,
    clock: 'edge',
    emittedBy: 'argus',
    resource: { serviceName: 'www', serviceInstanceId: null },
    span: null,
    session: { id: 'session-1', previousId: null },
    http: {
      method: 'GET',
      host: 'www.example.test',
      path: '/pricing',
      status: 200,
      location: null,
      contentType: 'text/html',
      linksOut: [],
      requestBytes: null,
      responseBytes: null,
      tool: null,
    },
    actor: {
      egress: 'egress-hash-1',
      userAgent: 'Claude-User',
      client: null,
      clientVersion: null,
      protocol: null,
      accept: null,
      fetchMetadata: null,
      network: null,
      signature: null,
      verifiedBot: null,
      transport: null,
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    content: null,
    redactions: [],
  };
}

async function ingestApp(
  runtime: DatabaseRuntime,
  signedIn: Graph,
  rawIngestTasks = 1,
  writeSessionSource = false,
) {
  const state = { now: NOW, principal: principalOf(signedIn) };
  const app = await buildApp({
    config: { ...config, rawIngestTasks, writeSessionSource },
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(state.principal),
      },
      agentCredentialValidator: {
        validateCredential: () =>
          Promise.resolve({
            credentialStatus: 'valid' as const,
            registrationId: AGENT_REGISTRATION,
            externalAuthOrgId: signedIn.organization.external_auth_id!,
            registrationStatus: 'verified' as const,
          }),
      },
      externalAuth: createExternalAuthStub(),
      now: () => state.now,
    },
  });

  async function newSource(workspaceId: string, label = 'www edge') {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/journey-sources`,
      headers: AUTHORIZATION,
      payload: { kind: 'edge', label },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{
      id: string;
      secret: string;
      hashKey: string;
      hint: string;
    }>();
  }

  function send(secret: string | undefined, events: unknown[]) {
    return app.inject({
      method: 'POST',
      url: '/ingest/events',
      headers:
        secret === undefined ? {} : { authorization: `Bearer ${secret}` },
      payload: { component: COMPONENT, events },
    });
  }

  return { app, state, newSource, send };
}

function storedEvents(runtime: DatabaseRuntime) {
  return runtime.db
    .selectFrom('journey_events')
    .selectAll()
    .orderBy('event_id')
    .execute();
}

describe('journey sources', () => {
  it("shows a new source's secret and the workspace's hash key once, and lists it by its secret's last characters", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'sources');
      const { app, newSource, send } = await ingestApp(runtime, owner);
      const url = `/v1/workspaces/${owner.workspace.id}/journey-sources`;

      const created = await newSource(owner.workspace.id);
      expect(created.secret).toMatch(/^ajs_/u);
      const { hash_key } = await runtime.db
        .selectFrom('workspaces')
        .select('hash_key')
        .where('id', '=', owner.workspace.id)
        .executeTakeFirstOrThrow();
      expect(created.hashKey).toBe(hash_key);

      const sent = await send(created.secret, [edgeEvent('e1', 1_000)]);
      expect(sent.statusCode, sent.body).toBe(200);
      const listed = await app.inject({
        method: 'GET',
        url,
        headers: {
          ...AUTHORIZATION,
          [JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER]: 'true',
        },
      });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.body).not.toContain(created.secret);
      expect(listed.body).not.toContain(created.hashKey);
      expect(listed.json()).toEqual({
        items: [
          {
            id: created.id,
            kind: 'edge',
            label: 'www edge',
            hint: created.hint,
            surfaces: ['edge'],
            createdAt: NOW.toISOString(),
            lastSeenAt: NOW.toISOString(),
            publicKey: null,
            payloadCapture: false,
          },
        ],
        nextCursor: null,
      });

      await app.close();
    });
  });

  // Fails if label, last-seen, or kind filtering is skipped or runs after the limit.
  it('filters live scoped sources by literal label, first-event state and kind before paging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'source-filters');
      const other = await graph(runtime, 'other-source-filters');
      const { app, state, newSource, send } = await ingestApp(runtime, owner);
      try {
        const url = `/v1/workspaces/${owner.workspace.id}/journey-sources`;
        await newSource(owner.workspace.id, 'Unrelated');
        const waiting = await newSource(owner.workspace.id, 'Northwind_ API');
        const receiving = await newSource(
          owner.workspace.id,
          'Northwind_ edge',
        );
        const browser = await app.inject({
          method: 'POST',
          url,
          headers: AUTHORIZATION,
          payload: { kind: 'browser', label: 'Northwind_ web' },
        });
        expect(browser.statusCode, browser.body).toBe(201);
        expect(
          (await send(receiving.secret, [edgeEvent('filter-event', 1_000)]))
            .statusCode,
        ).toBe(200);
        state.principal = principalOf(other);
        await newSource(other.workspace.id, 'Northwind_ foreign');
        expect(
          (await app.inject({ url, headers: AUTHORIZATION })).statusCode,
        ).toBe(404);
        state.principal = principalOf(owner);

        for (const [query, expected] of [
          ['q=nORTHWiND_&kind=edge&state=awaiting_first_event', waiting.id],
          ['q=nORTHWiND_&kind=edge&state=receiving', receiving.id],
          [
            'q=nORTHWiND_&kind=browser&state=awaiting_first_event',
            browser.json<{ id: string }>().id,
          ],
        ]) {
          const response = await app.inject({
            url: `${url}?${query}&limit=1`,
            headers: AUTHORIZATION,
          });
          expect(response.statusCode, response.body).toBe(200);
          expect(
            response
              .json<{ items: { id: string }[]; nextCursor: string | null }>()
              .items.map(({ id }) => id),
          ).toEqual([expected]);
          expect(
            response.json<{ nextCursor: string | null }>().nextCursor,
          ).toBeNull();
        }
        const literal = await app.inject({
          url: `${url}?q=%25`,
          headers: AUTHORIZATION,
        });
        expect(literal.json()).toEqual({ items: [], nextCursor: null });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone stores a secret as it is again, in any column, hashes
  // it one way to store and another to look up, or keeps a browser key only
  // as a hash: the listing could no longer show the key its pages carry.
  it("keeps a new source's secret only as its hash, takes calls with the secret it showed, and lists a browser key whole", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'hashed');
      const { app, newSource, send } = await ingestApp(runtime, owner);
      const url = `/v1/workspaces/${owner.workspace.id}/journey-sources`;
      const edge = await newSource(owner.workspace.id);
      const made = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
        payload: { kind: 'browser', label: 'www pages' },
      });
      expect(made.statusCode, made.body).toBe(201);
      const browser = made.json<{ id: string; secret: string }>();

      const { rows } = await sql<{ stored: string }>`
        select to_jsonb(journey_sources)::text as stored
        from journey_sources where id = ${edge.id}
      `.execute(runtime.db);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.stored).not.toContain(edge.secret);
      const sent = await send(edge.secret, [edgeEvent('e1', 1_000)]);
      expect(sent.statusCode, sent.body).toBe(200);
      const listed = await app.inject({
        method: 'GET',
        url,
        headers: AUTHORIZATION,
      });
      expect(listed.json<{ items: unknown[] }>().items).toEqual([
        expect.objectContaining({
          id: edge.id,
          hint: `…${edge.secret.slice(-4)}`,
          publicKey: null,
        }),
        expect.objectContaining({
          id: browser.id,
          hint: `…${browser.secret.slice(-4)}`,
          publicKey: browser.secret,
        }),
      ]);
      await app.close();
    });
  });

  // Fails if the old key is kept, or the answer names a key the workspace
  // was not given: every component given it would hash with a key no
  // source created later is shown, and what it sent would never be
  // compared with theirs.
  it("replaces a workspace's hash key, forgetting the old one, and shows sources created after it the new one", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'rotated');
      const { app, newSource } = await ingestApp(runtime, owner);
      const before = await newSource(owner.workspace.id);

      const replaced = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${owner.workspace.id}/journey-hash-key`,
        headers: AUTHORIZATION,
      });
      expect(replaced.statusCode, replaced.body).toBe(201);
      const { hashKey } = replaced.json<{ hashKey: string }>();
      expect(hashKey).not.toBe(before.hashKey);

      const { rows } = await sql<{ stored: string }>`
        select to_jsonb(workspaces)::text as stored
        from workspaces where id = ${owner.workspace.id}
      `.execute(runtime.db);
      expect(rows[0]?.stored).not.toContain(before.hashKey);
      expect((await newSource(owner.workspace.id, 'api edge')).hashKey).toBe(
        hashKey,
      );
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_type', 'metadata'])
          .where('resource_id', '=', owner.workspace.id)
          .execute(),
      ).toEqual([
        {
          action: 'journey_hash_key.replaced',
          resource_type: 'workspace',
          metadata: { workspaceId: owner.workspace.id },
        },
      ]);
      await app.close();
    });
  });

  // Fails if someone takes the person check off any of these routes: an
  // agent acting for an Admin passes the role check alone, and would hold a
  // source's secret, the workspace's hash key, or the power to cut a site's
  // components off. `coverage.ts` says no agent receives these.
  it.each([
    {
      route: 'lists sources',
      method: 'GET' as const,
      url: (workspaceId: string) =>
        `/v1/workspaces/${workspaceId}/journey-sources`,
    },
    {
      route: 'creates a source',
      method: 'POST' as const,
      url: (workspaceId: string) =>
        `/v1/workspaces/${workspaceId}/journey-sources`,
      payload: { kind: 'edge', label: 'agent edge' },
    },
    {
      route: 'revokes a source',
      method: 'DELETE' as const,
      url: (workspaceId: string, sourceId: string) =>
        `/v1/workspaces/${workspaceId}/journey-sources/${sourceId}`,
    },
    {
      route: "replaces the workspace's hash key",
      method: 'POST' as const,
      url: (workspaceId: string) =>
        `/v1/workspaces/${workspaceId}/journey-hash-key`,
    },
    {
      route: "turns on keeping a source's payloads",
      method: 'PUT' as const,
      url: (workspaceId: string, sourceId: string) =>
        `/v1/workspaces/${workspaceId}/journey-sources/${sourceId}/payload-capture`,
      payload: { payloadCapture: true },
    },
  ])(
    'refuses a claimed agent acting for an Admin that $route',
    async ({ method, url, payload }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const owner = await graph(runtime, 'agent-refused');
        const { app, state, newSource } = await ingestApp(runtime, owner);
        const source = await newSource(owner.workspace.id);
        const hashKey = () =>
          runtime.db
            .selectFrom('workspaces')
            .select('hash_key')
            .where('id', '=', owner.workspace.id)
            .executeTakeFirstOrThrow();
        const held = await hashKey();
        state.principal = agentOf(owner);

        const answer = await app.inject({
          method,
          url: url(owner.workspace.id, source.id),
          headers: AUTHORIZATION,
          ...(payload === undefined ? {} : { payload }),
        });

        expect(answer.statusCode, answer.body).toBe(403);
        expect(answer.body).not.toContain(source.hint);
        expect(
          await runtime.db
            .selectFrom('journey_sources')
            .select(['id', 'revoked_at', 'payload_capture'])
            .execute(),
        ).toEqual([
          { id: source.id, revoked_at: null, payload_capture: false },
        ]);
        expect(await hashKey()).toEqual(held);
        await app.close();
      });
    },
  );

  // Fails if someone sends payload capture to a reader that did not ask for
  // it: a tab still running a build from before it parses a source with a
  // strict schema, so it would refuse the new source and never show its
  // secret, the one time it is shown.
  it("answers a reader that did not ask for payload capture in the source's earlier shape", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'source-reader');
      const { app } = await ingestApp(runtime, owner);
      const url = `/v1/workspaces/${owner.workspace.id}/journey-sources`;
      const before = journeySourceSchema
        .omit({ payloadCapture: true })
        .strict();

      const created = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
        payload: { kind: 'edge', label: 'www edge' },
      });
      expect(created.statusCode, created.body).toBe(201);
      expect(
        journeySourceCreatedSchema
          .omit({ payloadCapture: true })
          .strict()
          .safeParse(created.json()).success,
      ).toBe(true);
      const listed = await app.inject({
        method: 'GET',
        url,
        headers: AUTHORIZATION,
      });
      const items = listed.json<{ items: unknown[] }>().items;
      expect(items).toHaveLength(1);
      expect(items.every((item) => before.safeParse(item).success)).toBe(true);

      const asked = await app.inject({
        method: 'GET',
        url,
        headers: {
          ...AUTHORIZATION,
          [JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER]: 'true',
        },
      });
      expect(asked.json()).toMatchObject({
        items: [{ payloadCapture: false }],
      });
      await app.close();
    });
  });

  // Fails if someone lets a member decide what customer content is kept, or
  // drops the audit fact: payload capture is an Admin's choice, on record.
  it("lets an Admin turn a source's payload capture on, and refuses a member", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'payload-capture');
      const { app, newSource } = await ingestApp(runtime, owner);
      const source = await newSource(owner.workspace.id);
      const url = `/v1/workspaces/${owner.workspace.id}/journey-sources/${source.id}/payload-capture`;

      const on = await app.inject({
        method: 'PUT',
        url,
        headers: {
          ...AUTHORIZATION,
          [JOURNEY_SOURCE_PAYLOAD_CAPTURE_HEADER]: 'true',
        },
        payload: { payloadCapture: true },
      });
      expect(on.statusCode, on.body).toBe(200);
      expect(on.json()).toMatchObject({ id: source.id, payloadCapture: true });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_id'])
          .where('org_id', '=', owner.organization.id)
          .where('action', '=', 'journey_source.payload_capture_set')
          .execute(),
      ).toEqual([
        {
          action: 'journey_source.payload_capture_set',
          resource_id: source.id,
        },
      ]);

      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('id', '=', owner.membership.id)
        .execute();
      const refused = await app.inject({
        method: 'PUT',
        url,
        headers: AUTHORIZATION,
        payload: { payloadCapture: false },
      });
      expect(refused.statusCode, refused.body).toBe(403);
      expect(
        await runtime.db
          .selectFrom('journey_sources')
          .select('payload_capture')
          .where('id', '=', source.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ payload_capture: true });
      await app.close();
    });
  });

  // Fails if a call writes its own time and surfaces whatever came since:
  // a call that arrived first and committed last would move the source's
  // last activity back, and show what an older component captured.
  it("keeps a source's latest call when an earlier one commits after it", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'latest');
      const { app, state, newSource } = await ingestApp(runtime, owner);
      const created = await newSource(owner.workspace.id);
      const sendAs = (surfaces: string[]) =>
        app.inject({
          method: 'POST',
          url: '/ingest/events',
          headers: { authorization: `Bearer ${created.secret}` },
          payload: {
            component: { ...COMPONENT, surfaces },
            events: [edgeEvent(`e-${surfaces.join('-')}`, 0)],
          },
        });

      state.now = new Date(NOW.getTime() + 60_000);
      expect((await sendAs(['edge', 'mcp'])).statusCode).toBe(200);
      state.now = NOW;
      expect((await sendAs(['edge'])).statusCode).toBe(200);
      const listed = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${owner.workspace.id}/journey-sources`,
        headers: AUTHORIZATION,
      });
      expect(
        listed.json<{ items: { surfaces: string[]; lastSeenAt: string }[] }>()
          .items,
      ).toMatchObject([
        {
          surfaces: ['edge', 'mcp'],
          lastSeenAt: new Date(NOW.getTime() + 60_000).toISOString(),
        },
      ]);
      await app.close();
    });
  });
});

describe('the collector', () => {
  it("stores a call's events in its source's workspace, stamped with that workspace and the collector's clock", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'tenant');
      const other = await graph(runtime, 'tenant-other');
      const { app, newSource, send } = await ingestApp(runtime, owner);
      const { id: sourceId, secret } = await newSource(owner.workspace.id);

      const response = await send(secret, [
        edgeEvent('e1', 1_000.25),
        edgeEvent('e2', 2_000),
      ]);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ accepted: 2, duplicates: 0 });

      const rows = await storedEvents(runtime);
      expect(rows).toEqual([
        expect.objectContaining({
          org_id: owner.organization.id,
          workspace_id: owner.workspace.id,
          event_id: 'e1',
          source_id: sourceId,
          surface: 'edge',
          start_ms: NOW.getTime() + 1_000.25,
          event: {
            ...edgeEvent('e1', 1_000.25),
            tenant: owner.workspace.id,
            observedAt: NOW.getTime(),
            hashKeyId: COMPONENT.hashKeyId,
          },
        }),
        expect.objectContaining({ event_id: 'e2' }),
      ]);
      const calls = await runtime.db
        .selectFrom('journey_ingest_calls')
        .selectAll()
        .execute();
      expect(calls).toEqual([
        expect.objectContaining({
          id: rows[0]?.call_id,
          source_id: sourceId,
          component_name: COMPONENT.name,
          component_version: COMPONENT.version,
          received_at: NOW,
          accepted: 2,
          duplicates: 0,
        }),
      ]);

      // An id longer than the store keeps is refused whole.
      const tooLong = await send(secret, [
        edgeEvent(`e${'4'.repeat(EVENT_ID_MAX_LENGTH)}`, 4_000),
      ]);
      expect(tooLong.statusCode, tooLong.body).toBe(400);
      expect(await storedEvents(runtime)).toHaveLength(2);

      // An event naming a tenant, even another real one, names nothing: the
      // field goes, and the event is stamped with its source's workspace.
      const named = await send(secret, [
        { ...edgeEvent('e3', 3_000), tenant: other.workspace.id },
      ]);
      expect(named.statusCode, named.body).toBe(200);
      expect((await storedEvents(runtime)).at(-1)?.event).toMatchObject({
        id: 'e3',
        tenant: owner.workspace.id,
      });
      await app.close();
    });
  });

  // Fails if the collector stops stamping the key a call names, or stamps a
  // value no key hashed: the linker could not tell a workspace's events on
  // either side of a key's replacement apart. Fails too if it stores a
  // hashed value whose key no one named, which could be compared with
  // nothing, or lets an event name its own key.
  it('stamps each event carrying a hashed value with the key its call names, and refuses one whose call names none', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'keyed');
      const { app, newSource } = await ingestApp(runtime, owner);
      const { secret } = await newSource(owner.workspace.id);
      const sendAs = (component: object, events: unknown[]) =>
        app.inject({
          method: 'POST',
          url: '/ingest/events',
          headers: { authorization: `Bearer ${secret}` },
          payload: { component, events },
        });
      const anonymous = (id: string) => ({
        ...edgeEvent(id, 0),
        actor: {
          egress: null,
          userAgent: 'Claude-User',
          client: null,
          clientVersion: null,
          protocol: null,
          accept: null,
          fetchMetadata: null,
          network: null,
          signature: null,
          verifiedBot: null,
          transport: null,
        },
      });
      const unnamed = {
        name: COMPONENT.name,
        version: COMPONENT.version,
        surfaces: COMPONENT.surfaces,
      };

      const named = await sendAs(COMPONENT, [
        edgeEvent('addressed', 0),
        anonymous('anonymous'),
      ]);
      expect(named.statusCode, named.body).toBe(200);
      const refused = await sendAs(unnamed, [edgeEvent('unnamed', 0)]);
      expect(refused.statusCode, refused.body).toBe(400);
      // The call names the key: a key an event names for itself goes.
      const selfNamed = await sendAs(COMPONENT, [
        { ...edgeEvent('self-named', 0), hashKeyId: 'ffffffffffffffff' },
      ]);
      expect(selfNamed.statusCode, selfNamed.body).toBe(200);
      // As an edge from before keys had ids sends, seeing no address.
      const old = await sendAs(unnamed, [anonymous('old-edge')]);
      expect(old.statusCode, old.body).toBe(200);
      // A CLI's session is a keyed hash too: a call naming no key may not
      // claim one, and one naming its key stamps it on the step.
      const fromCli = (id: string) => ({
        ...anonymous(id),
        session: { id: `cli:${'c'.repeat(32)}:20409`, previousId: null },
      });
      const unkeyedCli = await sendAs(unnamed, [fromCli('cli-unnamed')]);
      expect(unkeyedCli.statusCode, unkeyedCli.body).toBe(400);
      const keyedCli = await sendAs(COMPONENT, [fromCli('cli-named')]);
      expect(keyedCli.statusCode, keyedCli.body).toBe(200);

      expect(
        (await storedEvents(runtime)).map(({ event_id, event }) => [
          event_id,
          (event as { hashKeyId: unknown }).hashKeyId,
        ]),
      ).toEqual([
        ['addressed', COMPONENT.hashKeyId],
        ['anonymous', null],
        ['cli-named', COMPONENT.hashKeyId],
        ['old-edge', null],
        ['self-named', COMPONENT.hashKeyId],
      ]);
      await app.close();
    });
  });

  it('fails if someone counts calls instead of events, gives each task the whole allowance, or shares the allowance across workspaces', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const first = await graph(runtime, 'quota-first');
      const other = await graph(runtime, 'quota-other');
      const { app, state, newSource, send } = await ingestApp(
        runtime,
        first,
        30,
      );
      for (const owner of [first, other])
        await runtime.db
          .updateTable('workspaces')
          .set({ ingest_events_per_second: 1 })
          .where('org_id', '=', owner.organization.id)
          .where('id', '=', owner.workspace.id)
          .execute();

      const { secret } = await newSource(first.workspace.id);
      const secondKey = await newSource(first.workspace.id, 'another edge');
      state.principal = principalOf(other);
      const otherKey = await newSource(other.workspace.id);

      const accepted = await send(secret, [
        edgeEvent('a', 1_000),
        edgeEvent('b', 2_000),
      ]);
      expect(accepted.statusCode, accepted.body).toBe(200);
      const refused = await send(secondKey.secret, [edgeEvent('c', 3_000)]);
      expect(refused.statusCode, refused.body).toBe(429);
      const retryAfter = Number(refused.headers['retry-after']);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);

      const unaffected = await send(otherKey.secret, [edgeEvent('d', 4_000)]);
      expect(unaffected.statusCode, unaffected.body).toBe(200);
      expect((await storedEvents(runtime)).map((row) => row.event_id)).toEqual([
        'a',
        'b',
        'd',
      ]);
      await app.close();
    });
  });

  // Fails if someone leaves a refused batch charged to the workspace.
  it('preserves the remaining quota after refusing a batch', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'quota-refund');
      await runtime.db
        .updateTable('workspaces')
        .set({ ingest_events_per_second: 1 })
        .where('org_id', '=', owner.organization.id)
        .where('id', '=', owner.workspace.id)
        .execute();
      const { app, newSource, send } = await ingestApp(runtime, owner, 30);
      try {
        const { secret } = await newSource(owner.workspace.id);
        const first = await send(secret, [edgeEvent('first', 1_000)]);
        expect(first.statusCode, first.body).toBe(200);
        const second = edgeEvent('second', 2_000);
        const refused = await send(secret, [second, edgeEvent('third', 3_000)]);
        expect(refused.statusCode, refused.body).toBe(429);
        const remaining = await send(secret, [second]);
        expect(remaining.statusCode, remaining.body).toBe(200);
        expect(
          (await storedEvents(runtime)).map((row) => row.event_id),
        ).toEqual(['first', 'second']);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone refuses oversized batches even in an empty window,
  // or allows them to bypass a window that already holds a batch.
  it('admits one oversized batch into an empty quota window', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'quota-oversize');
      await runtime.db
        .updateTable('workspaces')
        .set({ ingest_events_per_second: 1 })
        .where('org_id', '=', owner.organization.id)
        .where('id', '=', owner.workspace.id)
        .execute();
      const { app, newSource, send } = await ingestApp(runtime, owner, 60);
      try {
        const { secret } = await newSource(owner.workspace.id);
        const batch = [edgeEvent('first', 1_000), edgeEvent('second', 2_000)];
        const first = await send(secret, batch);
        expect(first.statusCode, first.body).toBe(200);
        const repeat = await send(secret, batch);
        expect(repeat.statusCode, repeat.body).toBe(429);
        const small = await send(secret, [edgeEvent('third', 3_000)]);
        expect(small.statusCode, small.body).toBe(429);
        expect(
          (await storedEvents(runtime)).map((row) => row.event_id),
        ).toEqual(['first', 'second']);
      } finally {
        await app.close();
      }
    });
  });

  it('fails if someone keeps same-key items in preparation, loses duplicate counts, or returns an ignored insert as newly inserted', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'prepared');
      const { app, newSource, send } = await ingestApp(runtime, owner);
      const { secret } = await newSource(owner.workspace.id);
      const ingest = createJourneyIngestService({
        routing: pipelineModeCaptureRouting,
        database: runtime.db,
        now: () => NOW,
        linkRequests: { eventsArrived: () => Promise.resolve() },
        reportFailure: (error) => {
          throw error;
        },
        observeAccepted: () => undefined,
        observeNotification: () => undefined,
      });
      const source = await ingest.authenticate(secret);
      if (source === null) throw new Error('expected the created source');
      const component = journeyIngestRequestSchema.parse({
        component: COMPONENT,
        events: [edgeEvent('a', 1_000)],
      }).component;
      const a = {
        event: ingestEventSchema.parse(edgeEvent('a', 1_000)),
        hashKeyId: COMPONENT.hashKeyId,
      };
      const b = {
        event: ingestEventSchema.parse(edgeEvent('b', 2_000)),
        hashKeyId: COMPONENT.hashKeyId,
      };
      const frameA: FrameBatch = {
        id: 'frame-a',
        page: 'a',
        frames: [['mm', 0, 1, 1, 0, 0, NOW.getTime()]],
      };
      const frameB = { ...frameA, id: 'frame-b', page: 'b' };
      const printA = { id: 'print-a', page: 'a', components: {} };
      const printB = { ...printA, id: 'print-b', page: 'b' };
      const resource = {
        schemaVersion: 1,
        serviceName: 'test',
        serviceInstanceId: null,
        componentName: 'test',
        componentVersion: '0',
        hashKeyId: null,
        surfaces: null,
      } as const;
      const spanA = {
        ...resource,
        traceId: '1'.repeat(32),
        spanId: '1'.repeat(16),
        parentSpanId: null,
        name: 'span',
        kind: 1,
        start: NOW.getTime(),
        end: NOW.getTime(),
        scopeName: null,
        links: [],
        entryEventId: null,
        errorType: null,
        status: 0,
      };
      const spanB = { ...spanA, spanId: '2'.repeat(16) };
      const logA = {
        ...resource,
        recordId: 'log-a',
        traceId: null,
        spanId: null,
        timestamp: NOW.getTime(),
        severityNumber: 0,
        severityText: null,
        eventName: null,
        errorType: null,
        body: null,
      };
      const logB = { ...logA, recordId: 'log-b' };
      const base = { component, unknownFields: 0, tab: 'tab' };
      const first = await ingest.prepareCall(source, {
        ...base,
        events: [a],
        behaviour: [frameA],
        fingerprints: [printA],
        telemetry: { spans: [spanA], logs: [logA] },
      });
      await ingest.persistCall(first);
      const resend = await ingest.prepareCall(source, {
        ...base,
        events: [a, b, b],
        behaviour: [frameA, frameB, frameB],
        fingerprints: [printA, printB, printB],
        telemetry: {
          spans: [spanA, spanB, spanB],
          logs: [logA, logB, logB],
        },
      });
      expect(resend.events.map((event) => event.id)).toEqual(['a', 'b']);
      expect(resend.call.behaviour).toEqual([frameA, frameB]);
      expect(resend.call.fingerprints).toEqual([printA, printB]);
      expect(resend.call.telemetry?.spans).toEqual([spanA, spanB]);
      expect(resend.call.telemetry?.logs).toEqual([logA, logB]);
      const { counts, inserted } = await ingest.persistCall(resend);
      const count = { accepted: 1, duplicates: 2 };
      expect(counts).toEqual({
        events: count,
        behaviour: count,
        fingerprints: count,
        spans: count,
        logs: count,
      });
      expect(inserted.events.map((event) => event.id)).toEqual(['b']);
      expect(inserted.behaviour).toEqual([frameB]);
      expect(inserted.fingerprints).toEqual([printB]);
      expect(inserted.spans).toEqual([spanB]);
      expect(inserted.logs).toEqual([logB]);
      const same = await send(secret, [
        edgeEvent('c', 3_000),
        edgeEvent('c', 3_000),
      ]);
      expect(same.body).toBe('{"accepted":1,"duplicates":1}');
      const changed = await send(secret, [
        edgeEvent('d', 4_000),
        edgeEvent('d', 4_001),
      ]);
      expect(changed.statusCode, changed.body).toBe(409);
      await app.close();
    });
  });

  // Fails if a resend is compared with the stored copy as it was written
  // rather than as the schema reads it now: an event stored before a field
  // was added would be refused as different, and the new events sent with
  // it lost.
  it('counts a resent event as a duplicate and refuses a different event under a stored id, storing nothing of that call', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'resend');
      const { app, state, newSource, send } = await ingestApp(runtime, owner);
      const { secret } = await newSource(owner.workspace.id);

      const first = await send(secret, [
        edgeEvent('e1', 1_000),
        edgeEvent('e2', 2_000),
      ]);
      expect(first.json()).toEqual({ accepted: 2, duplicates: 0 });
      // One of them as the collector stored events before the caller's
      // facts and the wire's were on it: without those keys.
      await sql`
        update journey_events
        set event = jsonb_set(
          jsonb_set(
            event,
            '{actor}',
            (event -> 'actor') - 'clientVersion' - 'protocol' - 'accept'
              - 'fetchMetadata' - 'network' - 'signature' - 'verifiedBot'
              - 'transport'
          ),
          '{http}',
          (event -> 'http') - 'requestBytes' - 'responseBytes' - 'tool'
        )
        where event_id = 'e2'
      `.execute(runtime.db);

      // Resent a minute later, as a component retrying a lost answer does.
      state.now = new Date(NOW.getTime() + 60_000);
      const resent = await send(secret, [
        edgeEvent('e1', 1_000),
        edgeEvent('e2', 2_000),
        edgeEvent('e3', 3_000),
      ]);
      expect(resent.statusCode, resent.body).toBe(200);
      expect(resent.json()).toEqual({ accepted: 1, duplicates: 2 });

      const changed = edgeEvent('e1', 1_000);
      changed.http.status = 404;
      for (const events of [
        [changed, edgeEvent('e4', 4_000)],
        [
          edgeEvent('e5', 5_000),
          { ...edgeEvent('e5', 5_000), start: NOW.getTime() + 5_001 },
        ],
      ]) {
        const refused = await send(secret, events);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json<{ code: string }>().code).toBe('CONFLICT');
      }

      const rows = await storedEvents(runtime);
      expect(rows.map((row) => row.event_id)).toEqual(['e1', 'e2', 'e3']);
      expect(rows[0]?.event).toEqual({
        ...edgeEvent('e1', 1_000),
        tenant: owner.workspace.id,
        observedAt: NOW.getTime(),
        hashKeyId: COMPONENT.hashKeyId,
      });
      const calls = await runtime.db
        .selectFrom('journey_ingest_calls')
        .select(['accepted', 'duplicates'])
        .orderBy('received_at')
        .execute();
      expect(calls).toEqual([
        { accepted: 2, duplicates: 0 },
        { accepted: 1, duplicates: 2 },
      ]);
      await app.close();
    });
  });

  it('refuses a call, storing nothing, unless its secret names a live source in an undeleted workspace of an active organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const revokedOwner = await graph(runtime, 'revoked');
      const deletedOwner = await graph(runtime, 'deleted');
      const disabledOwner = await graph(runtime, 'disabled');
      const { app, state, newSource, send } = await ingestApp(
        runtime,
        revokedOwner,
      );
      const revoked = await newSource(revokedOwner.workspace.id);
      const revocation = await app.inject({
        method: 'DELETE',
        url: `/v1/workspaces/${revokedOwner.workspace.id}/journey-sources/${revoked.id}`,
        headers: AUTHORIZATION,
      });
      expect(revocation.json()).toEqual({ revokedSourceId: revoked.id });
      state.principal = principalOf(deletedOwner);
      const deleted = await newSource(deletedOwner.workspace.id);
      state.principal = principalOf(disabledOwner);
      const disabled = await newSource(disabledOwner.workspace.id);
      await sql`
        update workspaces
        set deleted_at = now(), deleted_by = created_by
        where id = ${deletedOwner.workspace.id}
      `.execute(runtime.db);
      await sql`
        update organizations set status = 'disabled'
        where id = ${disabledOwner.organization.id}
      `.execute(runtime.db);

      for (const [why, secret] of [
        ['no secret', undefined],
        ['an unknown secret', `ajs_${'x'.repeat(43)}`],
        ['a revoked source', revoked.secret],
        ['a deleted workspace', deleted.secret],
        ['a disabled organization', disabled.secret],
      ] as const) {
        const refused = await send(secret, [edgeEvent('e1', 1_000)]);
        expect(refused.statusCode, `${why}: ${refused.body}`).toBe(401);
        expect(refused.json<{ code: string }>().code).toBe(
          'AUTHENTICATION_REQUIRED',
        );
      }
      expect(await storedEvents(runtime)).toEqual([]);
      const calls = await runtime.db
        .selectFrom('journey_ingest_calls')
        .select('id')
        .execute();
      expect(calls).toEqual([]);
      await app.close();
    });
  });

  it('refuses a call, storing nothing, when its workspace is deleted or its organization disabled after its secret was checked', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const deletedOwner = await graph(runtime, 'late-deleted');
      const disabledOwner = await graph(runtime, 'late-disabled');
      const { app, state, newSource } = await ingestApp(runtime, deletedOwner);
      const deleted = await newSource(deletedOwner.workspace.id);
      state.principal = principalOf(disabledOwner);
      const disabled = await newSource(disabledOwner.workspace.id);
      await app.close();
      const ingest = createJourneyIngestService({
        routing: pipelineModeCaptureRouting,
        observeAccepted: () => undefined,
        observeNotification: () => undefined,
        database: runtime.db,
        linkRequests: { eventsArrived: () => Promise.resolve() },
        reportFailure: (error) => {
          throw error;
        },
        now: () => NOW,
      });
      // Both secrets are checked first, as the route does before the body.
      const sources = await Promise.all(
        [deleted.secret, disabled.secret].map((secret) =>
          ingest.authenticate(secret),
        ),
      );
      await sql`
        update workspaces
        set deleted_at = now(), deleted_by = created_by
        where id = ${deletedOwner.workspace.id}
      `.execute(runtime.db);
      await sql`
        update organizations set status = 'disabled'
        where id = ${disabledOwner.organization.id}
      `.execute(runtime.db);

      for (const source of sources) {
        if (source === null) throw new Error('a live secret named no source');
        await expect(
          ingest.ingest(
            source,
            journeyIngestRequestSchema.parse({
              component: COMPONENT,
              events: [edgeEvent('e1', 1_000)],
            }),
            0,
          ),
        ).rejects.toBeInstanceOf(AuthenticationError);
      }
      expect(await storedEvents(runtime)).toEqual([]);
    });
  });

  // Queue-only workers validate each event strictly before processing
  // any row. Even a null source would make the entire old worker call fail.
  it('keeps the default queue-only message readable by a legacy worker', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const queued: unknown[] = [];
      const ingest = createJourneyIngestService({
        routing: pipelineModeCaptureRouting,
        database: runtime.db,
        now: () => NOW,
        rawEvents: {
          send: (message) => {
            queued.push(...message.events.map((entry) => entry.event));
            return Promise.resolve();
          },
        },
        linkRequests: { eventsArrived: () => Promise.resolve() },
        reportFailure: (error) => {
          throw error;
        },
        observeAccepted: () => undefined,
        observeNotification: () => undefined,
      });
      const owner = await graph(runtime, 'mixed-session-reader');
      const edge = edgeEvent('edge', 1_000);
      const request = journeyIngestRequestSchema.parse({
        component: COMPONENT,
        events: [
          { ...edge, session: { ...edge.session, source: 'cookie' } },
          { ...edge, id: 'other', session: { ...edge.session, source: null } },
        ],
      });
      await ingest.ingest(
        {
          sourceId: '00000000-0000-4000-8000-000000000001',
          orgId: owner.organization.id,
          workspaceId: owner.workspace.id,
          kind: 'edge',
          payloadCapture: false,
          pipelineMode: 'clickhouse',
        },
        request,
        0,
      );
      const legacy = linkageEventSchema.extend({
        session: linkageEventSchema.shape.session
          .unwrap()
          .omit({ source: true })
          .nullable(),
      });
      expect(queued).toHaveLength(2);
      for (const row of queued)
        expect(legacy.parse(row).session).toEqual(edge.session);
    });
  });

  // Fails if the API stores a new session field while old strict readers
  // still consume its output, or strips it after the rollout.
  it.each([false, true])(
    'writes authenticated session provenance only when enabled (%s)',
    async (enabled) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const owner = await graph(runtime, 'session-provenance');
        const { app, newSource, send } = await ingestApp(
          runtime,
          owner,
          1,
          enabled,
        );
        try {
          const { secret } = await newSource(owner.workspace.id);
          const edge = edgeEvent('edge', 1_000);
          const session = { ...edge.session, source: 'cookie' };
          const first = await send(secret, [{ ...edge, session }]);
          expect(first.statusCode, first.body).toBe(200);
          const [stored] = await storedEvents(runtime);
          expect(stored?.event).toHaveProperty(
            'session',
            enabled ? session : edge.session,
          );
          const retry = await send(secret, [edge]);
          expect(retry.json()).toEqual({ accepted: 0, duplicates: 1 });
          const [afterRetry] = await storedEvents(runtime);
          expect(afterRetry?.event).toEqual(stored?.event);
        } finally {
          await app.close();
        }
      });
    },
  );

  // Fails if someone refuses a call for an unknown field (a newer SDK, or a
  // new script while an old task answers, would lose up to 500 events), lets
  // one reach the store (the linker reads stored events strictly, so the
  // workspace's window would stop reading), stops counting them, or compares
  // a resend with what it carried instead of what was kept: every retry of
  // such a call would be refused as a different event.
  it('removes fields it does not know, wherever they sit, stores none and counts them on the call', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'unknown-fields');
      const { app, newSource } = await ingestApp(runtime, owner);
      const { secret } = await newSource(owner.workspace.id);
      const event = edgeEvent('e1', 1_000);
      const payload = {
        component: { ...COMPONENT, newer: true },
        events: [
          {
            ...event,
            newer: { nested: ['anything'] },
            actor: { ...event.actor, newerAlso: 1, andAnother: 2 },
          },
        ],
        newest: 'call',
      };
      const send = () =>
        app.inject({
          method: 'POST',
          url: '/ingest/events',
          headers: { authorization: `Bearer ${secret}` },
          payload,
        });

      const first = await send();
      const again = await send();

      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toEqual({ accepted: 1, duplicates: 0 });
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json()).toEqual({ accepted: 0, duplicates: 1 });
      expect((await storedEvents(runtime)).map(({ event }) => event)).toEqual([
        {
          ...event,
          tenant: owner.workspace.id,
          observedAt: NOW.getTime(),
          hashKeyId: COMPONENT.hashKeyId,
        },
      ]);
      expect(
        await runtime.db
          .selectFrom('journey_ingest_calls')
          .select('unknown_fields')
          .execute(),
      ).toEqual([{ unknown_fields: 5 }, { unknown_fields: 5 }]);
      await app.close();
    });
  });

  // Fails if forgiving an unknown field forgives what stands beside it: a
  // surface this version cannot read would be stored, and the linker reads
  // stored events strictly.
  it.each([
    ['a new surface', { surface: 'hologram' }],
    ['a value of the wrong type', { start: 'yesterday' }],
    ['a missing field', { kind: undefined }],
  ])('still refuses a call for %s', async (_case, wrong) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'still-refused');
      const { app, newSource, send } = await ingestApp(runtime, owner);
      const { secret } = await newSource(owner.workspace.id);

      const answer = await send(secret, [
        { ...edgeEvent('e1', 1_000), newer: true, ...wrong },
      ]);

      expect(answer.statusCode, answer.body).toBe(400);
      expect(await storedEvents(runtime)).toEqual([]);
      await app.close();
    });
  });

  // Fails if someone lets text no store holds past the shared guard: the
  // call would fail at PostgreSQL as our 500, and the component would send
  // the same events again.
  it.each([
    ['a NUL in an id', { id: 'e\u0000' }],
    ['half a surrogate pair in an id', { id: 'e\ud83d' }],
    [
      'half a surrogate pair deep in an event',
      { markers: { served: [], seen: ['\udc00 marker'] } },
    ],
    ['half a surrogate pair in a field name', { '\ud83dnewer': true }],
  ])('refuses %s as a bad request', async (_case, text) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'bad-text');
      const { app, newSource, send } = await ingestApp(runtime, owner);
      const { secret } = await newSource(owner.workspace.id);

      const answer = await send(secret, [
        { ...edgeEvent('e1', 1_000), ...text },
      ]);

      expect(answer.statusCode, answer.body).toBe(400);
      expect(answer.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await storedEvents(runtime)).toEqual([]);
      await app.close();
    });
  });
});
