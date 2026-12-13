import { describe, expect, it } from 'vitest';
import { linkMarker, mintMarker } from '@agentrail/capture-schema';

import { DEFAULT_LINKAGE_CONFIG, linkJourneys } from '../src/index.js';
import { event, linked, partition, TENANT } from './support.js';

const BASE_MARKER = mintMarker(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

describe('marker collision and strict causality', () => {
  it('refuses lane-suffixed served markers as causal proofs', () => {
    const laneMarker = linkMarker(BASE_MARKER, 3);
    const linkage = linked([
      event('s1', 1_000, {
        markers: {
          served: [{ value: laneMarker, durable: false }],
          seen: [],
        },
      }),
      event('c1', 2_000, {
        markers: { served: [], seen: [laneMarker] },
      }),
    ]);
    expect(linkage.links).toEqual([]);
    expect(partition(linkage)).toEqual([['c1'], ['s1']]);
    expect(linkage.quality.invalidMarkers).toBe(1);
    expect(linkage.quality.unmatchedMarkers).toBe(1);
  });

  it('refuses duplicate serving claims on the same marker base', () => {
    const linkage = linked([
      event('s1', 1_000, {
        markers: {
          served: [{ value: BASE_MARKER, durable: false }],
          seen: [],
        },
      }),
      event('s2', 1_500, {
        markers: {
          served: [{ value: BASE_MARKER, durable: false }],
          seen: [],
        },
      }),
      event('c1', 2_000, {
        markers: { served: [], seen: [BASE_MARKER] },
      }),
    ]);
    expect(linkage.links).toEqual([]);
    expect(partition(linkage)).toEqual([['c1'], ['s1'], ['s2']]);
    expect(linkage.quality.unmatchedMarkers).toBe(1);
  });

  it('requires served timestamp to strictly precede seen timestamp', () => {
    const linkage = linked([
      event('a_server', 1_000, {
        markers: {
          served: [{ value: BASE_MARKER, durable: false }],
          seen: [],
        },
      }),
      event('b_seer', 1_000, {
        markers: { served: [], seen: [BASE_MARKER] },
      }),
    ]);
    expect(linkage.links).toEqual([]);
    expect(partition(linkage)).toEqual([['a_server'], ['b_seer']]);
  });
});

describe('scale and deterministic placement confidence', () => {
  it('avoids quadratic order-edge blowup between large same-timestamp layers', () => {
    const events = [];
    for (let i = 0; i < 200; i += 1) {
      events.push(
        event(`t1_${String(i).padStart(3, '0')}`, 1_000, {
          session: { id: 'sess-large', previousId: null },
        }),
      );
      events.push(
        event(`t2_${String(i).padStart(3, '0')}`, 2_000, {
          session: { id: 'sess-large', previousId: null },
        }),
      );
    }
    const linkage = linked(events);
    expect(linkage.journeys).toHaveLength(1);
    const journey = linkage.journeys[0];
    expect(journey?.order.layers).toHaveLength(2);
    // Bounded instead of 200 * 200 = 40,000 Cartesian edges.
    expect(journey?.order.edges.length).toBeLessThan(100);
  });

  it('keeps deterministic proven placement confidence at 1 regardless of caller falsePositiveRate', () => {
    const linkage = linkJourneys(
      {
        tenant: TENANT,
        events: [
          event('e1', 1_000, {
            session: { id: 'sess-1', previousId: null },
          }),
          event('e2', 2_000, {
            session: { id: 'sess-1', previousId: null },
          }),
        ],
      },
      {
        ...DEFAULT_LINKAGE_CONFIG,
        falsePositiveRate: {
          ...DEFAULT_LINKAGE_CONFIG.falsePositiveRate,
          session: 0.5,
        },
      },
    );
    expect(linkage.journeys[0]?.events.every((member) => member.p === 1)).toBe(
      true,
    );
  });
});
