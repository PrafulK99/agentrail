import type { JourneyInspection } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { whoBuilt } from './present';

const behaviour = (
  over: Partial<NonNullable<JourneyInspection['behaviour']>>,
): JourneyInspection['behaviour'] => ({
  harness: null,
  model: null,
  disagreement: null,
  ...over,
});

describe('who built the agent, as the journey’s header says it', () => {
  // Fails if someone shows one of two harnesses as the harness, drops a
  // harness's versions, or drops who runs the agent: each is what the API
  // sent and the page would not say.
  it('says a harness’s version, two harnesses, and who runs the agent', () => {
    expect(
      whoBuilt(
        behaviour({
          harness: { name: 'Codex', basis: 'declared' },
          harnessState: {
            state: 'named',
            names: ['Codex'],
            versions: ['0.166.0', '0.169.0'],
          },
        }),
      ).version,
    ).toBe('Several versions: 0.166.0, 0.169.0');
    expect(
      whoBuilt(
        behaviour({
          harnessState: {
            state: 'mixed',
            names: ['Claude Code', 'Codex'],
            versions: [],
          },
        }),
      ),
    ).toMatchObject({
      harness: null,
      mixed: 'Mixed: Claude Code and Codex each made calls',
    });
    expect(
      whoBuilt(
        behaviour({
          operator: {
            name: 'Google',
            via: 'verified_bot',
            category: 'Search Engine Crawler',
          },
        }),
      ).operator,
    ).toEqual({
      name: 'Google',
      how: 'Verified by your edge’s platform as Search Engine Crawler',
    });
  });

  // Fails if the row's library is shown as the harness's own name, the page
  // stops saying no call could be compared, says so beside a harness a check
  // named, or stops saying a matched harness also names itself so.
  it('says what the wire said beside the harness', () => {
    type State = NonNullable<
      NonNullable<JourneyInspection['behaviour']>['harnessState']
    >;
    const named = (
      over: Partial<State>,
      basis: 'declared' | 'verified' | 'observed' = 'declared',
    ) =>
      whoBuilt(
        behaviour({
          harness: { name: over.names?.[0] ?? 'Codex', basis },
          harnessState: {
            state: 'named',
            names: ['Codex'],
            versions: [],
            ...over,
          },
        }),
      ).wire;
    expect(
      named({
        names: ['acme-agent'],
        wire: 'matched',
        row: { name: 'Codex', measuredOn: '0.166.0' },
      }),
    ).toBe(
      'Its calls were written the way the HTTP library Codex uses writes them (measured on Codex 0.166.0)',
    );
    expect(named({ wire: 'not_read', row: null })).toBe(
      'None of its calls could be compared with how known agents write theirs, so only its own word names it',
    );
    expect(named({ wire: 'not_read', row: null }, 'verified')).toBeNull();
    expect(
      named(
        {
          wire: 'matched',
          row: { name: 'Codex', measuredOn: '0.166.0' },
          alsoDeclared: true,
        },
        'observed',
      ),
    ).toBe('It also names itself so');
    expect(named({})).toBeNull();
  });

  // Fails if the page drops why the headers named no harness, so a journey
  // whose calls matched no row and one that recorded no headers to compare both
  // read "Not known" alike; if a few matching calls outnumbered by the rest
  // read as naming the harness; or if the counts show beside a harness a
  // check named, or beside two.
  type Reading = NonNullable<
    NonNullable<JourneyInspection['behaviour']>['wireReading']
  >;
  const reading = (over: Partial<Reading>): Reading => ({
    state: 'not_read',
    read: 0,
    matched: 0,
    harness: null,
    ...over,
  });
  type Over = Partial<NonNullable<JourneyInspection['behaviour']>>;
  const named = (basis: 'declared' | 'observed' | 'verified'): Over => ({
    harness: { name: 'Codex', basis },
    harnessState: { state: 'named', names: ['Codex'], versions: [] },
  });
  it.each<[string, Over, string | null]>([
    [
      'no headers to compare',
      { wireReading: reading({}) },
      'None of its calls could be compared: none recorded both its Accept header and its header names',
    ],
    [
      'calls read that match no row',
      { wireReading: reading({ state: 'no_match', read: 17 }) },
      'Headers read on 17 calls; none matches a known agent',
    ],
    [
      'a row outnumbered',
      {
        wireReading: reading({
          state: 'outnumbered',
          read: 20,
          matched: 1,
          harness: 'Codex',
        }),
      },
      '1 of 20 readable calls matches Codex, too few to name it',
    ],
    [
      'a declared harness whose calls match no row',
      {
        ...named('declared'),
        wireReading: reading({ state: 'no_match', read: 1 }),
      },
      'Headers read on 1 call; none matches a known agent',
    ],
    [
      'a harness its calls named',
      {
        ...named('observed'),
        wireReading: reading({
          state: 'matched',
          read: 17,
          matched: 17,
          harness: 'Codex',
        }),
      },
      '17 of 17 readable calls match Codex',
    ],
    [
      'a harness a check named',
      {
        ...named('verified'),
        wireReading: reading({ state: 'no_match', read: 17 }),
      },
      null,
    ],
    [
      'two harnesses',
      {
        harnessState: {
          state: 'mixed',
          names: ['Claude Code', 'Codex'],
          versions: [],
        },
        wireReading: reading({ state: 'mixed', read: 2, matched: 2 }),
      },
      null,
    ],
    ['a journey of no MCP POST', { wireReading: null }, null],
  ])('says why the headers named a harness: %s', (_, over, line) => {
    expect(whoBuilt(behaviour(over)).wire).toBe(line);
  });

  // Fails if an API from before these fields makes the page say anything
  // new: no operator line, no version, no mixed state.
  it('says nothing new of an API from before them', () => {
    expect(
      whoBuilt(behaviour({ harness: { name: 'Codex', basis: 'observed' } })),
    ).toMatchObject({
      version: null,
      mixed: null,
      operator: null,
      wire: null,
    });
  });
});
