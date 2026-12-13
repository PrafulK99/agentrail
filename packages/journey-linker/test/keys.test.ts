import { linkMarker, parseMarker } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { joinKeysOf } from '../src/index.js';
import { event, marker, span } from './support.js';

describe('joinKeysOf', () => {
  it('names each correlation value by its kind, as journeys are stored under them', () => {
    const served = marker(1);
    const seen = linkMarker(marker(2), 4);
    const base = (value: string) => {
      const parsed = parseMarker(value);
      if (!parsed.valid) throw new Error('Not a marker.');
      return parsed.base;
    };
    expect(
      joinKeysOf(
        event('a', 1_000, {
          session: { id: 'v2', previousId: 'v1' },
          span: span('t1', 's1'),
          markers: {
            served: [{ value: served, durable: false }],
            seen: [seen, 'not-a-marker'],
          },
          registration: { id: 'reg-1', phase: 'created', claimedBy: null },
          principal: {
            kind: 'agent_registration',
            id: 'reg-2',
            actingUserId: null,
          },
        }),
      ),
    ).toEqual([
      'session:v2',
      'session:v1',
      'trace:t1',
      `marker:${base(served)}`,
      `marker:${base(seen)}`,
      'registration:reg-1',
      'registration:reg-2',
    ]);
  });

  it('names nothing for a step carrying no key, whatever it says of its caller', () => {
    expect(
      joinKeysOf(
        event('a', 1_000, {
          principal: { kind: 'user', id: 'u1', actingUserId: null },
          actor: { egress: 'hashed-address', userAgent: 'ExampleAgent/1.0' },
        }),
      ),
    ).toEqual([]);
  });
});
