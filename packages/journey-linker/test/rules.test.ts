import { linkMarker } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LINKAGE_CONFIG, linkJourneys } from '../src/index.js';
import {
  TENANT,
  event,
  journeyOfEvent,
  linked,
  marker,
  partition,
  span,
} from './support.js';

const MINUTE = 60_000;

describe('trace', () => {
  it('joins a whole trace and links each child to its parent causally', () => {
    const linkage = linked([
      event('root', 1_000, { span: span('t1', 's1') }),
      event('child', 1_010, {
        span: span('t1', 's2', { parentSpanId: 's1' }),
      }),
      event('sibling', 1_200, { span: span('t1', 's9') }),
      event('other', 1_000, { span: span('t2', 's1') }),
    ]);
    expect(partition(linkage)).toEqual([
      ['child', 'root', 'sibling'],
      ['other'],
    ]);
    const causal = linkage.links.filter(
      (link) => link.rule === 'trace' && link.causal,
    );
    expect(causal).toMatchObject([
      { from: 'root', to: 'child', identifier: 's1', status: 'active' },
    ]);
    const journey = journeyOfEvent(linkage, 'root');
    expect(journey.order.edges).toContainEqual({
      from: 'root',
      to: 'child',
      basis: 'causal',
    });
  });

  it('joins two observations of one request through the spans one reports beneath it', () => {
    // The edge saw the request (s1, with s2 beneath it); the server SDK
    // reported a span whose parent is s2.
    const linkage = linked([
      event('edge', 1_000, {
        span: span('t1', 's1', { subtreeSpanIds: ['s2'] }),
      }),
      event('sdk', 1_001, {
        span: span('t1', 's3', { parentSpanId: 's2' }),
      }),
    ]);
    expect(partition(linkage)).toEqual([['edge', 'sdk']]);
    expect(linkage.links).toMatchObject([
      {
        rule: 'trace',
        from: 'edge',
        to: 'sdk',
        causal: true,
        identifier: 's2',
      },
    ]);
  });

  it('counts a parent the window does not hold, but not a public entry', () => {
    const linkage = linked([
      event('orphan', 1_000, {
        span: span('t1', 's2', { parentSpanId: 'gone' }),
      }),
      event('entry', 1_000, {
        span: span('t2', 's2', { parentSpanId: 'caller', publicEntry: true }),
      }),
    ]);
    expect(linkage.quality.missingParents).toBe(1);
  });

  it('downgrades a trace longer than its bound so it joins nothing', () => {
    const config = {
      ...DEFAULT_LINKAGE_CONFIG,
      trace: { maxSteps: 10_000, maxDurationMs: MINUTE },
    };
    const linkage = linkJourneys(
      {
        tenant: TENANT,
        events: [
          event('early', 0, { span: span('t1', 's1') }),
          event('late', 2 * MINUTE, {
            span: span('t1', 's2', { parentSpanId: 's1' }),
          }),
        ],
      },
      config,
    );
    expect(linkage.journeys).toHaveLength(2);
    expect(linkage.links).toMatchObject([
      { status: 'downgraded', reason: 'trace_too_long' },
    ]);
    expect(
      linkage.quality.rules.find((rule) => rule.rule === 'trace')?.downgraded,
    ).toEqual({ trace_too_long: 1 });
  });

  it('orders by a span link and never joins on one', () => {
    const linkage = linked([
      event('producer', 1_000, { span: span('t1', 's1') }),
      event('consumer', 2_000, {
        span: span('t2', 's5', {
          links: [{ traceId: 't1', spanId: 's1' }],
        }),
      }),
    ]);
    expect(partition(linkage)).toEqual([['consumer'], ['producer']]);
    expect(linkage.links).toMatchObject([
      {
        rule: 'trace_link',
        from: 'producer',
        to: 'consumer',
        status: 'directional',
      },
    ]);
  });
});

describe('session', () => {
  it('joins steps of one session, and the session that continues it', () => {
    const linkage = linked([
      event('a', 1_000, { session: { id: 'v1', previousId: null } }),
      event('b', 2_000, { session: { id: 'v1', previousId: null } }),
      event('c', 3_000, { session: { id: 'v2', previousId: 'v1' } }),
      event('stranger', 1_500, { session: { id: 'v3', previousId: null } }),
    ]);
    expect(partition(linkage)).toEqual([['a', 'b', 'c'], ['stranger']]);
    const journey = journeyOfEvent(linkage, 'a');
    expect(journey.events.map((member) => member.eventId)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(journey.events.every((member) => member.state === 'proven')).toBe(
      true,
    );
    expect(journey.events.every((member) => member.p === 1)).toBe(true);
  });
});

describe('marker', () => {
  const served = marker(7);

  it('joins the step that served a marker to the step that came back with it, by its lane', () => {
    const linkage = linked([
      event('page', 1_000, {
        markers: { served: [{ value: served, durable: false }], seen: [] },
      }),
      event('follow', 5_000, {
        markers: { served: [], seen: [linkMarker(served, 3)] },
      }),
    ]);
    expect(partition(linkage)).toEqual([['follow', 'page']]);
    expect(linkage.links).toMatchObject([
      {
        rule: 'marker',
        from: 'page',
        to: 'follow',
        causal: true,
        lane: 3,
        status: 'active',
      },
    ]);
  });

  it('keeps apart a marker seen past the journey gap', () => {
    const linkage = linked([
      event('page', 0, {
        markers: { served: [{ value: served, durable: true }], seen: [] },
      }),
      event('much-later', 2 * DEFAULT_LINKAGE_CONFIG.marker.maxJourneyGapMs, {
        markers: { served: [], seen: [served] },
      }),
    ]);
    expect(linkage.journeys).toHaveLength(2);
    expect(linkage.links).toMatchObject([
      { rule: 'marker', status: 'downgraded', reason: 'marker_gap' },
    ]);
  });

  it('counts markers that do not decode and those no step in the window served', () => {
    const linkage = linked([
      event('a', 1_000, {
        markers: { served: [], seen: ['not-a-marker', marker(9)] },
      }),
    ]);
    expect(linkage.quality.invalidMarkers).toBe(1);
    expect(linkage.quality.unmatchedMarkers).toBe(1);
    expect(linkage.links).toEqual([]);
  });
});

describe('registration', () => {
  it('joins a registration to the requests its agent made under it', () => {
    const linkage = linked([
      event('register', 1_000, {
        registration: { id: 'reg-1', phase: 'created', claimedBy: null },
      }),
      event('call', 2_000, {
        principal: {
          kind: 'agent_registration',
          id: 'reg-1',
          actingUserId: null,
        },
      }),
      event('other-agent', 2_000, {
        principal: {
          kind: 'agent_registration',
          id: 'reg-2',
          actingUserId: null,
        },
      }),
    ]);
    expect(partition(linkage)).toEqual([['call', 'register'], ['other-agent']]);
  });
});

describe('journeys', () => {
  it('groups transitively across different keys', () => {
    const served = marker(3);
    const linkage = linked([
      event('a', 1_000, { session: { id: 'v1', previousId: null } }),
      event('b', 2_000, {
        session: { id: 'v1', previousId: null },
        span: span('t1', 's1'),
      }),
      event('c', 3_000, {
        span: span('t1', 's2', { parentSpanId: 's1' }),
        markers: { served: [{ value: served, durable: false }], seen: [] },
      }),
      event('d', 4_000, { markers: { served: [], seen: [served] } }),
      event('e', 2_500, { session: { id: 'v9', previousId: null } }),
    ]);
    expect(partition(linkage)).toEqual([['a', 'b', 'c', 'd'], ['e']]);
    const journey = journeyOfEvent(linkage, 'd');
    const rules = new Set(
      journey.events.flatMap((member) => {
        const link = linkage.links.find(
          (candidate) => candidate.id === member.via,
        );
        return link === undefined ? [] : [link.rule];
      }),
    );
    expect(rules).toEqual(new Set(['session', 'trace', 'marker']));
  });

  it('anchors on the earliest step naming a verified principal, else the earliest', () => {
    const signedIn = linked([
      event('visit', 1_000, { session: { id: 'v1', previousId: null } }),
      event('sign-in', 2_000, {
        session: { id: 'v1', previousId: null },
        principal: { kind: 'user', id: 'u1', actingUserId: null },
      }),
    ]);
    expect(signedIn.journeys[0]?.anchor).toEqual({
      eventId: 'sign-in',
      basis: 'principal',
    });
    expect(signedIn.journeys[0]?.id).toBe('journey:sign-in');
    const anonymous = linked([
      event('later', 2_000, { session: { id: 'v1', previousId: null } }),
      event('first', 1_000, { session: { id: 'v1', previousId: null } }),
    ]);
    expect(anonymous.journeys[0]?.anchor).toEqual({
      eventId: 'first',
      basis: 'earliest',
    });
  });

  it('reports a run with nothing in it', () => {
    const linkage = linked([]);
    expect(linkage.journeys).toEqual([]);
    expect(linkage.run).toMatchObject({
      eventCount: 0,
      windowStart: 0,
      windowEnd: 0,
    });
    expect(linkage.inference).toBeNull();
  });
});
