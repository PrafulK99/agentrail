import { describe, expect, it } from 'vitest';
import { periodAxis, periodWindow } from './period';

describe('periodWindow', () => {
  // Fails if someone starts the window 28 days back instead of on a Monday:
  // Mailer's first weekly point would cover a partial week.
  it('starts four weeks on a Monday, so the first week is whole', () => {
    // Friday 6 November 2026
    const window = periodWindow('month', new Date('2026-11-06T15:00:00Z'));
    expect(window).toEqual({
      from: new Date('2026-10-12T00:00:00Z'),
      interval: 'week',
    });
  });
  // Fails if someone takes getUTCDay() as days since Monday: on a Sunday the
  // window would start a week late.
  it('treats Sunday as the end of its week, not the start of the next', () => {
    const window = periodWindow('month', new Date('2026-11-08T23:00:00Z'));
    expect(window.from).toEqual(new Date('2026-10-12T00:00:00Z'));
  });
  // Fails if the 7-day view counts 7 days back plus today, an eighth point.
  it('covers the last seven days by day', () => {
    const window = periodWindow('week', new Date('2026-11-06T15:00:00Z'));
    expect(window).toEqual({
      from: new Date('2026-10-31T00:00:00Z'),
      interval: 'day',
    });
  });
});

describe('periodAxis', () => {
  // Fails if the chosen-share card's periods stop at the last period the API
  // sent instead of the filter's end: Mailer's month to Tuesday 8 December
  // would end on the week of 30 November.
  it('covers the filter from its first week to the week of its last day', () => {
    expect(
      periodAxis(
        '2026-11-16T00:00:00.000Z',
        '2026-12-08T15:00:00.000Z',
        'week',
      ),
    ).toEqual([
      '2026-11-16T00:00:00.000Z',
      '2026-11-23T00:00:00.000Z',
      '2026-11-30T00:00:00.000Z',
      '2026-12-07T00:00:00.000Z',
    ]);
    expect(
      periodAxis('2026-12-02T00:00:00.000Z', '2026-12-04T09:00:00.000Z', 'day'),
    ).toEqual([
      '2026-12-02T00:00:00.000Z',
      '2026-12-03T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
    ]);
  });
});
