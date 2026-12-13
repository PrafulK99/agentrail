import { describe, expect, it } from 'vitest';

import { createFetchBudget } from '../../../src/adapters/oauth-server/fetch-budget.js';

describe('the sign-in server’s metadata-document fetch budget', () => {
  // Fails if someone lets a host past its limit within a minute, counts the
  // limit across hosts, or never lets a host fetch again once its minute is
  // over.
  it('lets one host fetch up to its limit each minute, and other hosts their own', () => {
    let now = 0;
    const budget = createFetchBudget({ perMinute: 2, now: () => now });
    expect([
      budget.allow('a.test'),
      budget.allow('a.test'),
      budget.allow('a.test'),
    ]).toEqual([true, true, false]);
    expect(budget.allow('b.test')).toBe(true);
    now = 60_000;
    expect(budget.allow('a.test')).toBe(true);
  });
});
