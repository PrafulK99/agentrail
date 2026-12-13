import { describe, expect, it } from 'vitest';

import { event, journeyOfEvent, linked, partition, span } from './support.js';

const MINUTE = 60_000;
const alice = { kind: 'user', id: 'user-alice', actingUserId: null } as const;
const bob = { kind: 'user', id: 'user-bob', actingUserId: null } as const;
const http = (
  method: string,
  path: string,
  status: number,
  host = 'mcp.example.com',
) => ({
  method,
  host,
  path,
  status,
  location: null,
  contentType: null,
  linksOut: [],
  requestBytes: null,
  responseBytes: null,
  tool: null,
});

describe('verified identities across session proofs', () => {
  it('keeps two verified people apart even when their traces share an edge cookie', () => {
    const cookie = { id: 'cookie-1', previousId: null };
    const linkage = linked([
      event('edge-a', 1_000, { session: cookie, span: span('trace-a', 's1') }),
      event('server-a', 1_010, {
        span: span('trace-a', 's2', { parentSpanId: 's1' }),
        principal: alice,
      }),
      event('edge-b', 5_000, { session: cookie, span: span('trace-b', 's1') }),
      event('server-b', 5_010, {
        span: span('trace-b', 's2', { parentSpanId: 's1' }),
        principal: bob,
      }),
    ]);
    expect(partition(linkage)).toEqual([
      ['edge-a', 'server-a'],
      ['edge-b', 'server-b'],
    ]);
    const journey = journeyOfEvent(linkage, 'server-b');
    expect(journey.anchor).toEqual({ eventId: 'server-b', basis: 'principal' });
    expect(
      journey.events.find((member) => member.eventId === 'server-b')?.state,
    ).toBe('proven');
  });

  it('downgrades a cookie rotation when it crosses verified people', () => {
    const linkage = linked([
      event('alice-step', 1_000, {
        session: { id: 'visit-1', previousId: null },
        principal: alice,
      }),
      event('bob-step', 2_000, {
        session: { id: 'visit-2', previousId: 'visit-1' },
        principal: bob,
      }),
    ]);
    expect(partition(linkage)).toEqual([['alice-step'], ['bob-step']]);
    expect(linkage.links).toMatchObject([
      {
        rule: 'session',
        from: 'alice-step',
        to: 'bob-step',
        identifier: 'visit-1>visit-2',
        status: 'downgraded',
        reason: 'single_principal',
      },
    ]);
  });
});

describe('transport diagnostics and idle gaps', () => {
  it('keeps a refused MCP diagnostic out of a tool call’s journey', () => {
    const mcp = { id: 'mcp:session-1:2026-01-01', previousId: null };
    const linkage = linked([
      event('probe-get', 1_000, {
        surface: 'mcp',
        session: mcp,
        http: http('GET', '/mcp', 405),
      }),
      event('tool-call', 2_000, {
        surface: 'mcp',
        session: mcp,
        http: http('POST', '/mcp', 200),
      }),
    ]);
    expect(partition(linkage)).toEqual([['probe-get'], ['tool-call']]);
    expect(journeyOfEvent(linkage, 'tool-call').anchor).toEqual({
      eventId: 'tool-call',
      basis: 'earliest',
    });
  });

  it.each([
    ['consent', 'consent:grant-1:2026-01-01', [['after'], ['before']]],
    ['cookie', 'cookie-1', [['after', 'before']]],
  ] as const)(
    'applies the %s idle policy after thirty minutes',
    (_, id, expected) => {
      const session = { id, previousId: null };
      const linkage = linked([
        event('before', 0, { session, principal: alice }),
        event('after', 31 * MINUTE, { session, principal: alice }),
      ]);
      expect(partition(linkage)).toEqual(expected);
    },
  );
});
