import { describe, expect, it } from 'vitest';
import { journeyHref, journeyReturnHref } from './navigation';
import {
  DEFAULT_FILTERS,
  EMPTY_FILTERS,
  hasJourneyFilters,
  journeyFilterParams,
  journeyListQuery,
  readJourneyFilters,
} from './filters';

describe('journey filter URLs', () => {
  // Fails if a filter disappears across navigation or duplicate choices
  // create another cache identity for the same server query.
  it('round-trips every facet and date while canonicalizing choices', () => {
    const filters = readJourneyFilters(
      new URLSearchParams(
        'activity=diagnostics&q= pricing &who=person,agent,agent&identity=verified&surface=mcp,edge&evidence=has_ambiguous&from=2026-11-01T00:00:00.000Z&to=2026-11-03T00:00:00.000Z&minSteps=2&maxSteps=10&minDuration=60',
      ),
    );
    const query = journeyFilterParams(filters);
    expect(query).toEqual({
      activity: 'diagnostics',
      q: 'pricing',
      who: 'agent,person',
      identity: 'verified',
      surface: 'edge,mcp',
      evidence: 'has_ambiguous',
      range: undefined,
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-03T00:00:00.000Z',
      minSteps: '2',
      maxSteps: '10',
      minDuration: '60',
    });
    expect(
      journeyListQuery(filters, new Date('2026-11-04T00:00:00Z')),
    ).toMatchObject({ activity: 'diagnostics' });
    const detailUrl = journeyHref(
      'journey:demo',
      new URLSearchParams(
        'activity=diagnostics&evidence=has_ambiguous&range=7d&page=3&pageSize=50',
      ),
    );
    const returnUrl = new URL(
      detailUrl,
      'https://app.example.com',
    ).searchParams.get('return');
    expect(
      Object.fromEntries(
        new URLSearchParams(journeyReturnHref(returnUrl).split('?')[1]),
      ),
    ).toEqual({
      activity: 'diagnostics',
      evidence: 'has_ambiguous',
      range: '7d',
      page: '3',
      pageSize: '50',
    });
    expect(journeyReturnHref('https://evil.example/journeys?q=secret')).toBe(
      '/journeys',
    );
    expect(journeyReturnHref('/journeys/other')).toBe('/journeys');
    expect(
      readJourneyFilters(
        new URLSearchParams(
          'who=bogus&surface=unrecognized&from=nonsense&range=1y&minSteps=0&maxSteps=1.5',
        ),
      ),
    ).toEqual(EMPTY_FILTERS);
  });

  // Fails if Journeys opens on All, or if choosing All is stored as a bare
  // address and the next read puts Agents back.
  it('opens on Agents and keeps an explicit All', () => {
    expect(readJourneyFilters(new URLSearchParams())).toEqual(DEFAULT_FILTERS);
    expect(journeyListQuery(DEFAULT_FILTERS, new Date())).toMatchObject({
      who: 'agent',
    });
    expect(hasJourneyFilters(DEFAULT_FILTERS)).toBe(false);
    const all = readJourneyFilters(new URLSearchParams('who=all'));
    expect(all).toEqual(EMPTY_FILTERS);
    expect(journeyFilterParams(all).who).toBe('all');
    expect(journeyListQuery(all, new Date()).who).toBeUndefined();
    expect(hasJourneyFilters(all)).toBe(true);
  });
});

describe('journey receive dates', () => {
  // Fails if a preset is counted from the moment rather than the day's
  // start, which changes the query (and drops the loaded pages) on every
  // read, or if it reaches back one day short.
  it('sends a preset from the start of its first UTC day', () => {
    const today = new Date('2026-11-04T15:30:00.000Z');
    const query = (range: string) =>
      journeyListQuery(
        readJourneyFilters(new URLSearchParams({ range })),
        today,
      );
    expect(query('today')).toMatchObject({ from: '2026-11-04T00:00:00.000Z' });
    expect(query('7d')).toMatchObject({
      from: '2026-10-28T00:00:00.000Z',
      to: undefined,
    });
    // A preset replaces a custom range the address still carries.
    expect(
      journeyListQuery(
        readJourneyFilters(
          new URLSearchParams(
            'range=30d&from=2026-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z',
          ),
        ),
        today,
      ),
    ).toMatchObject({ from: '2026-10-05T00:00:00.000Z', to: undefined });
  });
});
