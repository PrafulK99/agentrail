import { describe, expect, it } from 'vitest';

import { readMembersInBatches } from '../../src/modules/journey-linking/service.js';

/**
 * How a run reads the members of the journeys it reopens: a bounded number
 * of journeys per read, each batch whole, and the rows in the stores' own
 * event id order, as one read of them all would give.
 */

interface Member {
  readonly event_id: string;
  readonly journey_id: string;
}

const bytes = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** A store's member read: these journeys' members after `after`, by bytes. */
function store(members: readonly Member[], pageSize: number) {
  const asked: (readonly string[])[] = [];
  const page = (journeyIds: readonly string[], after: string | null) => {
    asked.push(journeyIds);
    return Promise.resolve(
      members
        .filter(
          (row) =>
            journeyIds.includes(row.journey_id) &&
            (after === null || bytes(row.event_id, after) > 0),
        )
        .toSorted((a, b) => bytes(a.event_id, b.event_id))
        .slice(0, pageSize),
    );
  };
  return { asked, page };
}

describe('the members a run reads of the journeys it reopens', () => {
  // Fails if someone drops the batching from `readMembersInBatches`, so
  // every journey goes to one read again: on prod 13,000 of them made
  // PostgreSQL scan the whole journey table, past its statement timeout, so
  // every attempt of the workspace failed.
  it('asks for at most a batch of journeys per read, and puts each journey in one batch', async () => {
    const journeys = ['j1', 'j2', 'j3', 'j4', 'j5'];
    const members = journeys.map((journey, index) => ({
      event_id: `e${String(index)}`,
      journey_id: journey,
    }));
    const { asked, page } = store(members, 2);

    const read = await readMembersInBatches(page, journeys, 2);

    expect(Math.max(...asked.map((ids) => ids.length))).toBe(2);
    // A full page asks its batch again for the next page.
    const batches = [...new Set(asked.map((ids) => ids.join(',')))];
    expect(batches).toEqual(['j1,j2', 'j3,j4', 'j5']);
    expect(read).toEqual(members);
  });

  // Fails if someone reads one page per batch: a journey with more members
  // than a page would lose the rest, and the run would link it short.
  it('reads every page of a batch', async () => {
    const members = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
      event_id: id,
      journey_id: 'long',
    }));
    const { page } = store(members, 2);

    expect(await readMembersInBatches(page, ['long'], 2)).toEqual(members);
  });

  // Fails if someone keeps the batches in the order they were read, or
  // sorts by JavaScript's string order: U+1F600 is two UTF-16 units below
  // U+E000 but above it in UTF-8 bytes, the order `collate "C"` and
  // ClickHouse give one read of every journey.
  it('returns the members in the stores’ byte order of event ids', async () => {
    const members: Member[] = [
      { event_id: 'b', journey_id: 'first' },
      { event_id: '\u{1F600}', journey_id: 'first' },
      { event_id: 'a', journey_id: 'second' },
      { event_id: '', journey_id: 'second' },
    ];
    const { page } = store(members, 10);

    const read = await readMembersInBatches(page, ['first', 'second'], 1);

    expect(read.map(({ event_id }) => event_id)).toEqual([
      'a',
      'b',
      '',
      '\u{1F600}',
    ]);
  });
});
