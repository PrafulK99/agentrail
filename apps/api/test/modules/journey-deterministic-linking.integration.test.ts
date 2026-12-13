import type { DatabaseRuntime } from '@agentrail/db';
import type { IngestEvent } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { createJourneyLinkingEngine } from '../../src/adapters/journey-linking/journey-linker-engine.js';
import { pipelineModeCaptureRouting } from '../../src/adapters/raw-store/capture-routing.js';
import { createJourneyIngestService } from '../../src/modules/journey-ingest/ingest-service.js';
import { insertSource } from '../../src/modules/journey-ingest/repository.js';
import { storedSecret } from '../../src/modules/journey-ingest/service.js';
import { linkedJourneyDetailSchema } from '../../src/modules/journey-linking/output.js';
import { createJourneyLinkingService } from '../../src/modules/journey-linking/service.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

// Exercise the default journey linker through the database-backed job.

const NOW = new Date('2026-09-22T12:00:00.000Z');
const MINUTE = 60_000;
const COMPONENT = {
  name: '@agentrail/edge',
  version: '0.1.0',
  surfaces: ['edge'],
  hashKeyId: '0123456789abcdef',
} as const;

/** A workspace with one live edge source, its collector and its linking job. */
async function workspace(
  runtime: DatabaseRuntime,
  name: string,
  clock: { now: Date },
) {
  const graph = await insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: `external-deterministic-${name}`,
    orgExternalAuthId: `external-deterministic-${name}-org`,
  });
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const row = await insertSource(runtime.db, {
    ...scope,
    kind: 'edge',
    label: 'www edge',
    ...storedSecret('edge', `ajs_${name.padEnd(43, 'x')}`),
    createdBy: graph.user.id,
    now: clock.now,
  });
  const source = {
    ...scope,
    sourceId: row.id,
    kind: row.kind,
    payloadCapture: false,
  };
  const ingest = createJourneyIngestService({
    routing: pipelineModeCaptureRouting,
    observeAccepted: () => undefined,
    observeNotification: () => undefined,
    database: runtime.db,
    linkRequests: { eventsArrived: () => Promise.resolve() },
    reportFailure: (error) => {
      throw error;
    },
    now: () => clock.now,
  });
  const linking = createJourneyLinkingService({
    reportFailure: (error) => {
      throw error;
    },
    database: runtime.db,
    engine: createJourneyLinkingEngine(),
    now: () => clock.now,
  });
  const send = (events: readonly IngestEvent[]) =>
    ingest.ingest(
      source,
      {
        component: { ...COMPONENT, surfaces: [...COMPONENT.surfaces] },
        events: [...events],
      },
      0,
    );
  return { scope, send, linking };
}

/**
 * One request our edge saw. Every one comes from the same address with the
 * same User-Agent, so nothing but the session can tell two journeys apart.
 */
function edgeEvent(id: string, start: number, session: string): IngestEvent {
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
    session: { id: session, previousId: null },
    http: {
      method: 'GET',
      host: 'www.example.com',
      path: `/${id}`,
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

/** The workspace's journeys with their members, in id order. */
async function journeysOf(
  runtime: DatabaseRuntime,
  scope: { readonly orgId: string; readonly workspaceId: string },
) {
  const journeys = await runtime.db
    .selectFrom('linked_journeys')
    .select(['id', 'events', 'proven', 'inferred', 'actor_harness', 'detail'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('id')
    .execute();
  const members = await runtime.db
    .selectFrom('linked_journey_members')
    .select(['event_id', 'journey_id', 'state'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('event_id')
    .execute();
  return { journeys, members };
}

describe('the linking job on Core’s journey linker', () => {
  // Fails if someone links Core's journeys on anything but explicit keys
  // (here the address and User-Agent every step shares), stores an inferred
  // link or a behaviour read, or stops writing members with their journeys.
  it('joins a session’s steps into one proven journey, and never steps that share only an address and a User-Agent', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const clock = { now: NOW };
      const { scope, send, linking } = await workspace(runtime, 'a', clock);
      const at = NOW.getTime() - 5 * MINUTE;
      await send([
        edgeEvent('a-1', at, 'session-a'),
        edgeEvent('a-2', at + 1_000, 'session-a'),
        edgeEvent('b-1', at + 2_000, 'session-b'),
      ]);

      const outcome = await linking.link(scope);

      expect(outcome).toMatchObject({ kind: 'linked', journeys: 2 });
      const { journeys, members } = await journeysOf(runtime, scope);
      expect(
        journeys.map(({ id, events, proven, inferred, actor_harness }) => ({
          id,
          events,
          proven,
          inferred,
          actor_harness,
        })),
      ).toEqual([
        {
          id: 'journey:a-1',
          events: 2,
          proven: 2,
          inferred: 0,
          actor_harness: null,
        },
        {
          id: 'journey:b-1',
          events: 1,
          proven: 1,
          inferred: 0,
          actor_harness: null,
        },
      ]);
      expect(members).toEqual([
        { event_id: 'a-1', journey_id: 'journey:a-1', state: 'proven' },
        { event_id: 'a-2', journey_id: 'journey:a-1', state: 'proven' },
        { event_id: 'b-1', journey_id: 'journey:b-1', state: 'proven' },
      ]);
      const detail = linkedJourneyDetailSchema.parse(journeys[0]?.detail);
      expect(detail.links.map((link) => [link.rule, link.status])).toEqual([
        ['session', 'active'],
      ]);
      const run = await runtime.db
        .selectFrom('journey_linking_runs')
        .select(['model', 'inference'])
        .where('workspace_id', '=', scope.workspaceId)
        .executeTakeFirstOrThrow();
      expect(run).toEqual({ model: null, inference: null });
    });
  });

  // Fails if someone stops reopening a stored journey by the keys a late
  // step shares with it (the step would start a journey of its own), or
  // links a pending call twice.
  it('reopens the stored journey a late step shares a session with, and links nothing again once nothing is pending', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const clock = { now: NOW };
      const { scope, send, linking } = await workspace(runtime, 'late', clock);
      const at = NOW.getTime() - 5 * MINUTE;
      await send([edgeEvent('first', at, 'session-late')]);
      expect(await linking.link(scope)).toMatchObject({ kind: 'linked' });

      clock.now = new Date(NOW.getTime() + 2 * MINUTE);
      await send([edgeEvent('second', at + 3 * MINUTE, 'session-late')]);
      const reopened = await linking.link(scope);

      expect(reopened).toMatchObject({
        kind: 'linked',
        journeys: 1,
        newEvents: 1,
        events: 2,
      });
      const { journeys, members } = await journeysOf(runtime, scope);
      expect(journeys.map(({ id, events }) => ({ id, events }))).toEqual([
        { id: 'journey:first', events: 2 },
      ]);
      expect(members.map((member) => member.journey_id)).toEqual([
        'journey:first',
        'journey:first',
      ]);
      expect(await linking.link(scope)).toEqual({ kind: 'up-to-date' });
      expect((await journeysOf(runtime, scope)).journeys).toHaveLength(1);
    });
  });

  // Fails if someone lets a run read or reopen another workspace's journeys
  // by a key they share: two tenants' sessions may carry the same id.
  it('keeps two workspaces’ journeys apart when their steps carry the same session id', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const clock = { now: NOW };
        const one = await workspace(runtime, 'one', clock);
        const two = await workspace(runtime, 'two', clock);
        const at = NOW.getTime() - 5 * MINUTE;
        await one.send([edgeEvent('one-1', at, 'shared-session')]);
        await two.send([edgeEvent('two-1', at + 1_000, 'shared-session')]);
        await one.linking.link(one.scope);
        await two.linking.link(two.scope);

        clock.now = new Date(NOW.getTime() + MINUTE);
        await two.send([edgeEvent('two-2', at + 2_000, 'shared-session')]);
        await two.linking.link(two.scope);

        const first = await journeysOf(runtime, one.scope);
        const second = await journeysOf(runtime, two.scope);
        expect(first.members.map((member) => member.event_id)).toEqual([
          'one-1',
        ]);
        expect(
          second.members.map((member) => [member.event_id, member.journey_id]),
        ).toEqual([
          ['two-1', 'journey:two-1'],
          ['two-2', 'journey:two-1'],
        ]);
      },
      { maxConnections: 2 },
    );
  });
});
