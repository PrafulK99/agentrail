import { linkJourneys } from '@agentrail/journey-linker';
import {
  CONSENT_SESSION_PREFIX,
  MCP_SESSION_PREFIX,
  carriesKeyedHash,
  linkageEventSchema,
  type IngestEvent,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { keyedHash } from 'agentrail-core';
import { describe, expect, it } from 'vitest';

import { createAgentrailJourneyRecorder } from '../../../src/adapters/agentrail/journey-recorder.js';
import { stepCallerOf } from '../../../src/domain/step-caller.js';
import type { RecordedRequest } from '../../../src/ports/journey-recorder.js';
import type { IpLocationLookup } from '../../../src/ports/ip-location.js';

const MINUTE = 60_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A midnight UTC ahead of now, since a send's deadline runs from its answer. */
const MIDNIGHT = (Math.floor(Date.now() / DAY) + 2) * DAY;
/** Noon UTC, so hours either way stay in one day. */
const NOON = MIDNIGHT + 12 * HOUR;

/** One connected app's MCP call, as the plugin hands it to the recorder. */
function call(
  consent: string,
  start: number,
  clientId = 'client_codex',
  mcpSessionId: string | null = null,
): RecordedRequest {
  return {
    start,
    end: start + 20,
    surface: 'mcp',
    kind: 'tool.call',
    method: 'POST',
    host: 'mcp.agentrail.test',
    path: '/mcp',
    queryDropped: false,
    status: 200,
    location: null,
    locationQueryDropped: false,
    contentType: 'application/json',
    requestBytes: null,
    responseBytes: null,
    tool: null,
    traceparent: null,
    address: '203.0.113.9',
    userAgent: 'codex_cli_rs/0.50',
    client: 'codex-mcp-client',
    clientVersion: null,
    protocol: null,
    accept: null,
    fetchMetadata: null,
    signature: null,
    transport: null,
    principal: {
      kind: 'oauth_client',
      id: `${clientId}:${consent}`,
      actingUserId: 'user_1',
      client: clientId,
    },
    mcpSessionId,
    content: null,
  };
}

/** What the real recorder sends, stamped as the collector stamps it. */
async function sent(
  requests: readonly RecordedRequest[],
  locateAddress: IpLocationLookup = () => Promise.resolve(null),
  writeSessionSource?: boolean,
) {
  const events: LinkageEvent[] = [];
  const recorder = createAgentrailJourneyRecorder({
    endpoint: 'http://collector.test',
    secret: 'ajs_test',
    hashKey: 'recorder-test-hash-key',
    version: 'test',
    locateAddress,
    ...(writeSessionSource === undefined ? {} : { writeSessionSource }),
    onError: (error) => {
      throw error;
    },
    fetch: (_url, init) => {
      const body = JSON.parse(init?.body as string) as {
        component: { hashKeyId: string };
        events: IngestEvent[];
      };
      for (const event of body.events)
        events.push(
          linkageEventSchema.parse({
            ...event,
            tenant: 'workspace',
            observedAt: event.start,
            hashKeyId: carriesKeyedHash(event)
              ? body.component.hashKeyId
              : null,
          }),
        );
      return Promise.resolve(new Response('{}', { status: 200 }));
    },
  });
  for (const request of requests) await recorder.record(request);
  return events;
}

describe('a connected app’s client', () => {
  // Fails if someone drops the client id's field from a connected app's step:
  // the step would read as one stored before the field, and the client's own
  // name would be taken for its token's client id.
  it.each([['its client id', 'client_codex', 'client_codex']])(
    'keeps the name it gives apart from %s',
    async (_, clientId, read) => {
      const request = call('consent_a', NOON);
      const [event] = await sent([
        {
          ...request,
          principal: {
            kind: 'oauth_client',
            id: 'consent_a',
            actingUserId: null,
            client: clientId,
          },
        },
      ]);
      expect(event?.principal?.client).toBe(clientId);
      expect(event === undefined ? null : stepCallerOf(event)).toEqual({
        name: 'codex-mcp-client',
        oauthClient: read,
      });
    },
  );
});

describe('a connected app’s consent as a session', () => {
  it('retains approximate location while exporting only a hash of the client address', async () => {
    const location = {
      country: 'US',
      region: 'California',
      city: 'San Francisco',
      source: 'dbip',
      observedAt: '2026-11-10T12:00:00.000Z',
    } as const;
    const request = call('location-consent', NOON);
    const events = await sent([request], () => Promise.resolve(location));
    expect(events[0]?.actor).toMatchObject({ location });
    expect(JSON.stringify(events)).not.toContain(request.address);
  });
  // Fails if someone drops the session from a connected app's events, or
  // takes it from anything but the consent: its steps would join no proven
  // journey, or two consents of one client would be proven one journey.
  it('proves one consent’s calls one journey, and never joins two consents', async () => {
    const first = [
      call('consent_a', NOON),
      call('consent_a', NOON + 10 * MINUTE),
      call('consent_a', NOON + 20 * MINUTE),
    ];
    const other = [call('consent_b', NOON + 5 * MINUTE)];
    const events = await sent([...first, ...other]);
    const consents = new Set(events.map((event) => event.session?.id));
    expect(consents.size).toBe(2);
    expect(events[0]?.redactions).toContainEqual({
      field: 'session.id',
      reason: 'keyed_hash',
    });

    const window = { tenant: 'workspace', events };
    const proven = linkJourneys(window);
    expect(
      proven.journeys.map((journey) => journey.events.length).sort(),
    ).toEqual([1, 3]);
    expect(
      proven.journeys
        .flatMap((journey) => journey.events)
        .every((member) => member.state === 'proven'),
    ).toBe(true);
    expect(new Set(proven.links.map((found) => found.rule))).toEqual(
      new Set(['session']),
    );
  });

  // Fails if someone keys the session on the consent alone. A consent lasts
  // for weeks and a journey settles only after a whole quiet window: the one
  // consent in production's sample ran 37 hours with gaps of at most 2.25,
  // so one journey would take every day's work of an app used daily.
  it('starts a new session each UTC day', async () => {
    const events = await sent([
      call('consent_a', MIDNIGHT - 10 * HOUR),
      call('consent_a', MIDNIGHT - 1),
      call('consent_a', MIDNIGHT),
      call('consent_a', MIDNIGHT + 10 * HOUR),
    ]);
    const days = events.map((event) => event.session?.id);
    expect(days[0]).toBe(days[1]);
    expect(days[2]).toBe(days[3]);
    expect(days[1]).not.toBe(days[2]);
  });

  // Fails if someone keys a step's session on the day alone although its
  // client sent back the id the server issued (two sittings of a day would
  // be one journey), on the id alone (a connection that never goes idle
  // would be one journey without end), or on the id when it sent none.
  it('keys a session on the id the client sent back within its day, and on the day when it sent none', async () => {
    const withId = (at: number, id: string) =>
      call('consent_a', at, 'client_codex', id);
    const events = await sent([
      withId(MIDNIGHT + MINUTE, 'sitting-1'),
      withId(MIDNIGHT + 2 * MINUTE, 'sitting-1'),
      withId(MIDNIGHT + 3 * MINUTE, 'sitting-2'),
      call('consent_a', MIDNIGHT + 4 * MINUTE),
      call('consent_a', MIDNIGHT + 5 * MINUTE),
      withId(MIDNIGHT - MINUTE, 'sitting-1'),
    ]);
    const [first, again, other, noId, noIdAgain, dayBefore] = events.map(
      (event) => event.session?.id,
    );
    expect(first).toBe(again);
    expect(other).not.toBe(first);
    expect(noId).toBe(noIdAgain);
    expect(noId).not.toBe(first);
    expect(noId).not.toBe(other);
    expect(dayBefore).not.toBe(first);
  });

  // Fails if someone omits consent provenance on OAuth sessions or lets two
  // distinct OAuth consents collide when both send the same mcpSessionId.
  it('stamps consent provenance and keeps distinct OAuth consents isolated even with the same mcpSessionId', async () => {
    const events = await sent(
      [
        call('consent_a', NOON),
        call('consent_a', NOON + MINUTE, 'client_codex', 'shared-sitting'),
        call('consent_b', NOON + 2 * MINUTE, 'client_codex', 'shared-sitting'),
      ],
      undefined,
      true,
    );
    for (const event of events) {
      expect(event.session?.id.startsWith(CONSENT_SESSION_PREFIX)).toBe(true);
      expect(event.session?.source).toBe('consent');
    }
    expect(events[0]?.session?.id).not.toBe(events[1]?.session?.id);
    expect(events[1]?.session?.id).not.toBe(events[2]?.session?.id);
  });
});

/** An anonymous or non-OAuth MCP call, as the plugin hands it to the recorder. */
function mcpCall(
  start: number,
  mcpSessionId: string | null = null,
  principal: RecordedRequest['principal'] = null,
  options?: {
    readonly mcpSessionVerified?: boolean;
    readonly address?: string;
  },
): RecordedRequest {
  return {
    start,
    end: start + 20,
    surface: 'mcp',
    kind: 'tool.call',
    method: 'POST',
    host: 'mcp.example.com',
    path: '/mcp',
    queryDropped: false,
    status: 200,
    location: null,
    locationQueryDropped: false,
    contentType: 'application/json',
    requestBytes: null,
    responseBytes: null,
    tool: null,
    traceparent: null,
    address: options?.address ?? '203.0.113.10',
    userAgent: 'example-mcp-client/1.0',
    client: 'example-mcp-client',
    clientVersion: '1.0.0',
    protocol: '2025-06-18',
    accept: 'application/json',
    fetchMetadata: null,
    signature: null,
    transport: null,
    principal,
    mcpSessionId,
    ...(options?.mcpSessionVerified !== undefined
      ? { mcpSessionVerified: options.mcpSessionVerified }
      : {}),
    content: null,
  };
}

// Fails if a rolling deployment sends new keys to an older strict reader.
it('keeps the legacy OAuth and MCP session shape until readers are deployed', async () => {
  const events = await sent([
    call('consent', NOON),
    mcpCall(NOON, 'server-issued', null, { mcpSessionVerified: true }),
    mcpCall(NOON, 'authenticated', {
      kind: 'user',
      id: 'user-1',
      actingUserId: null,
      client: null,
    }),
  ]);
  const legacy = linkageEventSchema.shape.session
    .unwrap()
    .omit({ source: true });
  expect(events).toHaveLength(3);
  for (const { session } of events)
    expect(legacy.safeParse(session).success).toBe(true);
});

describe('anonymous and non-OAuth MCP sessions', () => {
  // Fails if someone drops server-verified mcpSessionId for anonymous MCP
  // callers, omits the UTC day cap, skips keyed hashing, or omits provenance.
  it('preserves server-verified mcpSessionId for anonymous MCP callers under mcp:<hash>:<day>', async () => {
    const day = String(Math.floor(NOON / DAY));
    const previousDay = String(Math.floor((MIDNIGHT - MINUTE) / DAY));
    const expectedAnonHash = await keyedHash(
      'recorder-test-hash-key',
      'anon-sitting-1',
    );

    const events = await sent(
      [
        mcpCall(NOON, 'anon-sitting-1', null, { mcpSessionVerified: true }),
        mcpCall(NOON + 10 * MINUTE, 'anon-sitting-1', null, {
          mcpSessionVerified: true,
        }),
        mcpCall(NOON + 15 * MINUTE, 'anon-sitting-2', null, {
          mcpSessionVerified: true,
        }),
        mcpCall(MIDNIGHT - MINUTE, 'anon-sitting-1', null, {
          mcpSessionVerified: true,
        }),
      ],
      undefined,
      true,
    );

    const [first, again, other, dayBefore] = events;

    expect(first?.session).toEqual({
      id: `${MCP_SESSION_PREFIX}${expectedAnonHash}:${day}`,
      previousId: null,
      source: 'mcp',
    });
    expect(again?.session).toEqual(first?.session);
    expect(other?.session?.id.startsWith(MCP_SESSION_PREFIX)).toBe(true);
    expect(other?.session?.id).not.toBe(first?.session?.id);
    expect(other?.session?.source).toBe('mcp');
    expect(dayBefore?.session).toEqual({
      id: `${MCP_SESSION_PREFIX}${expectedAnonHash}:${previousDay}`,
      previousId: null,
      source: 'mcp',
    });
    expect(first?.redactions).toContainEqual({
      field: 'session.id',
      reason: 'keyed_hash',
    });
    expect(JSON.stringify(events)).not.toContain('anon-sitting-1');

    // Verified anonymous MCP steps sharing an mcpSessionId on the same UTC day prove one journey.
    const proven = linkJourneys({
      tenant: 'workspace',
      events: events.slice(0, 3),
    });
    expect(
      proven.journeys.map((journey) => journey.events.length).sort(),
    ).toEqual([1, 2]);
    expect(new Set(proven.links.map((found) => found.rule))).toEqual(
      new Set(['session']),
    );
  });

  // Fails if someone hashes an unverified client-supplied Mcp-Session-Id on
  // unauthenticated requests, letting unrelated anonymous callers merge.
  it('ignores unverified mcpSessionId on unauthenticated requests so strangers cannot merge', async () => {
    const events = await sent([
      mcpCall(NOON, 'forged-shared-sitting', null, {
        address: '203.0.113.10',
      }),
      mcpCall(NOON + MINUTE, 'forged-shared-sitting', null, {
        mcpSessionVerified: false,
        address: '198.51.100.20',
      }),
    ]);

    for (const event of events) {
      expect(event.session).toBeNull();
      expect(event.redactions).not.toContainEqual({
        field: 'session.id',
        reason: 'keyed_hash',
      });
    }
    expect(JSON.stringify(events)).not.toContain('forged-shared-sitting');

    const linked = linkJourneys({ tenant: 'workspace', events });
    expect(linked.journeys).toHaveLength(2);
    expect(linked.links).toHaveLength(0);
  });

  // Fails if someone drops mcpSessionId for non-OAuth principals, lets two
  // distinct non-OAuth principals collide on one header value, or emits a
  // session / session.id redaction when no mcpSessionId is present.
  it('captures principal-scoped mcpSessionId for non-OAuth principals and leaves absent ids null', async () => {
    const day = String(Math.floor(NOON / DAY));
    const expectedAgentHash = await keyedHash(
      'recorder-test-hash-key',
      'agent_registration:reg_example_1:session:agent-sitting-1',
    );

    const [nonOAuth, otherPrincipal, withoutId] = await sent(
      [
        mcpCall(NOON + 20 * MINUTE, 'agent-sitting-1', {
          kind: 'agent_registration',
          id: 'reg_example_1',
          actingUserId: null,
          client: null,
        }),
        mcpCall(NOON + 21 * MINUTE, 'agent-sitting-1', {
          kind: 'agent_registration',
          id: 'reg_example_2',
          actingUserId: null,
          client: null,
        }),
        mcpCall(NOON + 25 * MINUTE, null),
      ],
      undefined,
      true,
    );

    expect(nonOAuth?.session).toEqual({
      id: `${MCP_SESSION_PREFIX}${expectedAgentHash}:${day}`,
      previousId: null,
      source: 'mcp',
    });
    expect(otherPrincipal?.session?.id.startsWith(MCP_SESSION_PREFIX)).toBe(
      true,
    );
    expect(otherPrincipal?.session?.id).not.toBe(nonOAuth?.session?.id);
    expect(otherPrincipal?.session?.source).toBe('mcp');
    expect(nonOAuth?.redactions).toContainEqual({
      field: 'session.id',
      reason: 'keyed_hash',
    });
    expect(withoutId?.session).toBeNull();
    expect(withoutId?.redactions).not.toContainEqual({
      field: 'session.id',
      reason: 'keyed_hash',
    });
    expect(JSON.stringify([nonOAuth, otherPrincipal, withoutId])).not.toContain(
      'agent-sitting-1',
    );
  });
});
