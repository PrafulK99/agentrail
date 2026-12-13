import { describe, expect, it } from 'vitest';

import {
  DuplicateEventError,
  DuplicateSpanError,
  linkJourneys,
} from '../src/index.js';
import { TENANT, event, linked, partition, span } from './support.js';

const session = { id: 'v1', previousId: null } as const;

describe('late arrival', () => {
  it('links a late step into the stored journey it shares a key with, keeping its id', () => {
    const stored = [
      event('a', 1_000, { session }),
      event('b', 2_000, { session }),
    ];
    const before = linked(stored);
    const after = linked([...stored, event('late', 9_000, { session })]);
    expect(after.journeys.map((journey) => journey.id)).toEqual(
      before.journeys.map((journey) => journey.id),
    );
    expect(partition(after)).toEqual([['a', 'b', 'late']]);
  });

  it('moves the anchor to a late step that started earlier', () => {
    const stored = [
      event('a', 1_000, { session }),
      event('b', 2_000, { session }),
    ];
    const after = linked([...stored, event('earlier', 500, { session })]);
    expect(after.journeys.map((journey) => journey.id)).toEqual([
      'journey:earlier',
    ]);
  });

  it('joins two stored journeys a late step bridges', () => {
    const stored = [
      event('a', 1_000, { session }),
      event('x', 1_000, { span: span('t1', 's1') }),
    ];
    expect(linked(stored).journeys).toHaveLength(2);
    const after = linked([
      ...stored,
      event('bridge', 3_000, {
        session,
        span: span('t1', 's2', { parentSpanId: 's1' }),
      }),
    ]);
    expect(partition(after)).toEqual([['a', 'bridge', 'x']]);
  });
});

describe('idempotency', () => {
  const events = [
    event('a', 1_000, { session, span: span('t1', 's1') }),
    event('b', 1_000, { span: span('t1', 's2', { parentSpanId: 's1' }) }),
    event('c', 2_000, { session }),
    event('d', 3_000, { session: { id: 'v2', previousId: null } }),
  ];

  it('links a second delivery of a step as the step itself', () => {
    const [first] = events;
    if (first === undefined) throw new Error('No event.');
    expect(linked([...events, structuredClone(first)])).toEqual(linked(events));
  });

  it('gives the same linkage whatever order the steps arrive in', () => {
    expect(linked([...events].reverse())).toEqual(linked(events));
  });

  it('refuses two different steps under one id', () => {
    expect(() =>
      linkJourneys({
        tenant: TENANT,
        events: [event('a', 1_000), event('a', 1_001)],
      }),
    ).toThrow(DuplicateEventError);
  });

  it('refuses two different steps claiming one span', () => {
    expect(() =>
      linkJourneys({
        tenant: TENANT,
        events: [
          event('a', 1_000, { span: span('t1', 's1') }),
          event('b', 1_000, { span: span('t1', 's1') }),
        ],
      }),
    ).toThrow(DuplicateSpanError);
  });
});
