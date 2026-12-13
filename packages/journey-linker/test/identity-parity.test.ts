import {
  CLI_SESSION_PREFIX,
  CONSENT_SESSION_PREFIX,
  MCP_SESSION_PREFIX,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { joinKeysOf } from '../src/index.js';
import { event, linked, partition, span } from './support.js';

const MINUTE = 60_000;

const user = (id: string): LinkageEvent['principal'] => ({
  kind: 'user',
  id,
  actingUserId: null,
});

/** A visit's edge step on a cookie, and the app step its trace reached. */
function visit(
  name: string,
  start: number,
  cookie: string,
  principal: LinkageEvent['principal'],
) {
  const trace = `trace-${name}`;
  return [
    event(`edge-${name}`, start, {
      surface: 'edge',
      session: { id: cookie, previousId: null },
      span: span(trace, 's1'),
    }),
    event(`app-${name}`, start + 10, {
      span: span(trace, 's2', { parentSpanId: 's1' }),
      principal,
    }),
  ];
}

describe('verified identity', () => {
  it('splits a cookie shared by two people whose traces each name one of them', () => {
    const linkage = linked([
      ...visit('a', 1_000, 'cookie-1', user('alice')),
      ...visit('b', 2_000, 'cookie-1', user('bob')),
    ]);
    expect(partition(linkage)).toEqual([
      ['app-a', 'edge-a'],
      ['app-b', 'edge-b'],
    ]);
    expect(linkage.links.find((link) => link.rule === 'session')).toMatchObject(
      {
        from: 'edge-a',
        to: 'edge-b',
        status: 'downgraded',
        reason: 'single_principal',
      },
    );
    const session = linkage.quality.rules.find(
      (rule) => rule.rule === 'session',
    );
    expect(session?.downgraded).toEqual({ single_principal: 1 });
  });

  it('does not continue a rotated session into another person', () => {
    const linkage = linked([
      event('old-1', 1_000, {
        session: { id: 'cookie-old', previousId: null },
        principal: user('alice'),
      }),
      event('old-2', 2_000, {
        session: { id: 'cookie-old', previousId: null },
      }),
      event('new-1', 3_000, {
        session: { id: 'cookie-new', previousId: 'cookie-old' },
        principal: user('bob'),
      }),
      event('new-2', 4_000, {
        session: { id: 'cookie-new', previousId: null },
      }),
    ]);
    expect(partition(linkage)).toEqual([
      ['new-1', 'new-2'],
      ['old-1', 'old-2'],
    ]);
  });

  it('still joins one person across a cookie, and an anonymous visit to the one person its trace names', () => {
    const samePerson = linked([
      ...visit('a', 1_000, 'cookie-1', user('alice')),
      ...visit('b', 2_000, 'cookie-1', user('alice')),
    ]);
    expect(partition(samePerson)).toEqual([
      ['app-a', 'app-b', 'edge-a', 'edge-b'],
    ]);
    const oneNamed = linked([
      ...visit('a', 1_000, 'cookie-1', null),
      ...visit('b', 2_000, 'cookie-1', user('alice')),
    ]);
    expect(partition(oneNamed)).toEqual([
      ['app-a', 'app-b', 'edge-a', 'edge-b'],
    ]);
    expect(oneNamed.links.every((link) => link.status === 'active')).toBe(true);
  });

  it('takes an agent acting for a person to be that person', () => {
    const linkage = linked([
      event('agent', 1_000, {
        session: { id: 'cookie-1', previousId: null },
        principal: {
          kind: 'agent_instance',
          id: 'agent-1',
          actingUserId: null,
        },
      }),
      event('person', 2_000, {
        session: { id: 'cookie-1', previousId: null },
        principal: user('alice'),
      }),
      event('claimed', 3_000, {
        session: { id: 'cookie-1', previousId: null },
        principal: {
          kind: 'agent_instance',
          id: 'agent-1',
          actingUserId: 'alice',
        },
      }),
    ]);
    expect(partition(linkage)).toEqual([['agent', 'claimed', 'person']]);
  });
});

describe('sessions with no idle timeout of their own', () => {
  it.each([CONSENT_SESSION_PREFIX, MCP_SESSION_PREFIX, CLI_SESSION_PREFIX])(
    'joins no %s steps more than 30 minutes idle apart',
    (prefix) => {
      const session = { id: `${prefix}h1:2026-01-01`, previousId: null };
      const linkage = linked([
        event('first', 0, { session, end: 5 * MINUTE }),
        event('second', 20 * MINUTE, { session }),
        // 31 minutes after the last step ended, though 51 after the first began.
        event('third', 51 * MINUTE, { session }),
        event('fourth', 60 * MINUTE, { session }),
      ]);
      expect(partition(linkage)).toEqual([
        ['first', 'second'],
        ['fourth', 'third'],
      ]);
    },
  );

  it('measures idle from the latest end, and keeps a cookie session whole', () => {
    const consent = {
      id: `${CONSENT_SESSION_PREFIX}c1:2026-01-01`,
      previousId: null,
    };
    const longRunning = linked([
      event('long', 0, { session: consent, end: 40 * MINUTE }),
      event('short', 1 * MINUTE, { session: consent }),
      event('late', 60 * MINUTE, { session: consent }),
    ]);
    expect(partition(longRunning)).toEqual([['late', 'long', 'short']]);
    const cookie = { id: 'cookie-1', previousId: null };
    const visit = linked([
      event('a', 0, { session: cookie }),
      event('b', 120 * MINUTE, { session: cookie }),
    ]);
    expect(partition(visit)).toEqual([['a', 'b']]);
  });
});

describe('MCP transport diagnostics', () => {
  it('keeps a refused MCP transport attempt in a journey of its own', () => {
    const session = {
      id: `${MCP_SESSION_PREFIX}h1:2026-01-01`,
      previousId: null,
    };
    const mcp = (method: string, status: number) => ({
      method,
      host: 'mcp.example.com',
      path: '/mcp',
      status,
      location: null,
      contentType: null,
      linksOut: [],
      requestBytes: null,
      responseBytes: null,
      tool: null,
    });
    const linkage = linked([
      event('call', 1_000, {
        surface: 'mcp',
        session,
        span: span('t1', 's1'),
        http: mcp('POST', 200),
      }),
      event('probe', 1_100, {
        surface: 'mcp',
        session,
        span: span('t1', 's2', { parentSpanId: 's1' }),
        http: mcp('GET', 405),
      }),
      event('next-call', 1_200, {
        surface: 'mcp',
        session,
        span: span('t1', 's3', { parentSpanId: 's2' }),
        http: mcp('POST', 200),
      }),
    ]);
    expect(partition(linkage)).toEqual([['call', 'next-call'], ['probe']]);
    expect(
      linkage.links.filter(
        (link) => link.from === 'probe' || link.to === 'probe',
      ),
    ).toEqual([]);
  });
});

const client = (actingUserId: string | null): LinkageEvent['principal'] => ({
  kind: 'oauth_client',
  id: 'client-1',
  actingUserId,
});

const cookie = (id: string) => ({ session: { id, previousId: null } });

describe('agent claims within the evidence for a link', () => {
  it('takes no claim from a refused MCP transport attempt', () => {
    const linkage = linked([
      event('client', 1_000, {
        ...cookie('cookie-1'),
        principal: client(null),
      }),
      event('alice', 2_000, {
        ...cookie('cookie-1'),
        principal: user('alice'),
      }),
      event('probe', 3_000, {
        surface: 'mcp',
        principal: client('alice'),
        http: {
          method: 'GET',
          host: 'mcp.example.com',
          path: '/mcp',
          status: 405,
          location: null,
          contentType: null,
          linksOut: [],
          requestBytes: null,
          responseBytes: null,
          tool: null,
        },
      }),
    ]);
    expect(partition(linkage)).toEqual([['alice'], ['client'], ['probe']]);
  });

  it('takes no claim from another session to join an unclaimed agent to a person', () => {
    const linkage = linked([
      event('client', 1_000, {
        ...cookie('cookie-1'),
        principal: client(null),
      }),
      event('alice', 2_000, {
        ...cookie('cookie-1'),
        principal: user('alice'),
      }),
      event('claimed', 3_000, {
        ...cookie('cookie-2'),
        principal: client('alice'),
      }),
    ]);
    expect(partition(linkage)).toEqual([['alice'], ['claimed'], ['client']]);
  });

  it('keeps one agent acting for one person whole, whoever another session shows it acting for', () => {
    const elsewhere = linked([
      event('a1', 1_000, { ...cookie('cookie-1'), principal: client('alice') }),
      event('a2', 2_000, { ...cookie('cookie-1'), principal: client('alice') }),
      event('b', 3_000, { ...cookie('cookie-2'), principal: client('bob') }),
    ]);
    expect(partition(elsewhere)).toEqual([['a1', 'a2'], ['b']]);
    const sameSession = linked([
      event('a1', 1_000, { ...cookie('cookie-1'), principal: client('alice') }),
      event('a2', 2_000, { ...cookie('cookie-1'), principal: client('alice') }),
      event('b', 3_000, { ...cookie('cookie-1'), principal: client('bob') }),
    ]);
    expect(partition(sameSession)).toEqual([['a1', 'a2'], ['b']]);
  });
});

describe('session rotation', () => {
  // A stored source can identify a server session without a reserved
  // prefix. Neither endpoint may turn such a session into a cookie.
  it.each(['mcp', 'cli', 'consent', 'ephemeral'] as const)(
    'refuses a rotation when either endpoint has source %s',
    (source) => {
      const first = event('old', 0);
      const next = event('new', 1_000);
      const old = { id: 'old-session', previousId: null };
      const current = { id: 'new-session', previousId: old.id };
      const previous = { ...old, source };
      const successor = { ...current, source };
      expect(
        partition(
          linked([
            { ...first, session: previous },
            { ...next, session: current },
          ]),
        ),
      ).toEqual([['new'], ['old']]);
      expect(
        partition(
          linked([
            { ...first, session: old },
            { ...next, session: successor },
          ]),
        ),
      ).toEqual([['new'], ['old']]);
    },
  );

  // Fails if a claimed rotation can bridge independent server sessions or
  // reopen a journey through a key that cannot prove membership.
  it.each([
    ['mcp:old', 'mcp:new'],
    ['cli:old', 'cli:new'],
    ['consent:old', 'consent:new'],
    ['cookie', 'cli:new'],
    ['mcp:old', 'cookie'],
  ])('ignores a previousId from %s to %s', (previousId, id) => {
    const first = event('old', 0, {
      session: { id: previousId, previousId: null },
    });
    const next = event('new', 1_000, { session: { id, previousId } });
    expect(partition(linked([first, next]))).toEqual([['new'], ['old']]);
    expect(joinKeysOf(next)).toEqual([`session:${id}`]);
  });
});

describe('a trace naming two people', () => {
  it('downgrades every link of the trace, not only those past the second person', () => {
    const linkage = linked([
      event('first', 1_000, {
        span: span('t1', 's1'),
        principal: user('alice'),
      }),
      event('middle', 2_000, {
        span: span('t1', 's2', { parentSpanId: 's1' }),
      }),
      event('last', 3_000, {
        span: span('t1', 's3', { parentSpanId: 's2' }),
        principal: user('bob'),
      }),
    ]);
    expect(partition(linkage)).toEqual([['first'], ['last'], ['middle']]);
    expect(
      linkage.links
        .filter((link) => link.rule === 'trace')
        .map((link) => [link.status, link.reason]),
    ).toEqual([
      ['downgraded', 'single_principal'],
      ['downgraded', 'single_principal'],
    ]);
  });

  // Fails if rotation links copy the previous session's events or merge its
  // whole claim map per successor (quadratic work) instead of consulting each
  // session's cached claims lazily.
  it('reads each session’s claims linearly across many rotated successors with populated claims', () => {
    let principalReads = 0;
    const counted = (base: ReturnType<typeof event>) => {
      const value = base.principal;
      return Object.defineProperty({ ...base }, 'principal', {
        enumerable: true,
        get() {
          principalReads += 1;
          return value;
        },
      });
    };
    const prior = Array.from({ length: 200 }, (_, index) =>
      counted(
        event(`old-${String(index)}`, index * 10, {
          session: { id: 'cookie-old', previousId: null },
          principal: {
            kind: 'oauth_client',
            id: `agent-${String(index)}`,
            actingUserId: `user-${String(index)}`,
          },
        }),
      ),
    );
    const successors = Array.from({ length: 200 }, (_, index) =>
      counted(
        event(`new-${String(index)}`, 10_000 + index * 10, {
          session: {
            id: `cookie-new-${String(index)}`,
            previousId: 'cookie-old',
          },
          principal: user(`user-${String(index)}`),
        }),
      ),
    );

    // Instrument Map iteration deterministically (no timing flake): eagerly
    // merging the prior session's claim map per successor traverses all 200
    // entries × 200 successors (>40,000 Map steps), while lazy `.get()` stays
    // linear (<5,000 steps).
    const originalIterator = Map.prototype[Symbol.iterator];
    let mapSteps = 0;
    Map.prototype[Symbol.iterator] = function <K, V>(
      this: Map<K, V>,
    ): MapIterator<[K, V]> {
      const inner = originalIterator.call(this) as MapIterator<[K, V]>;
      return {
        [Symbol.iterator]() {
          return this;
        },
        next() {
          mapSteps += 1;
          return inner.next();
        },
        return: inner.return?.bind(inner),
        throw: inner.throw?.bind(inner),
      } as MapIterator<[K, V]>;
    };
    let linkage;
    try {
      linkage = linked([...prior, ...successors]);
    } finally {
      Map.prototype[Symbol.iterator] = originalIterator;
    }
    expect(linkage.journeys.length).toBeGreaterThan(1);
    expect(principalReads).toBeLessThan(5_000);
    expect(mapSteps).toBeLessThan(15_000);
  });
});
