import { describe, expect, it } from 'vitest';
import type { PrCheckSummary } from '@agentrail/contracts';
import { checksPerDay } from './checks-per-day';

function check(
  checkedAt: Date,
  conclusion: PrCheckSummary['conclusion'],
): PrCheckSummary {
  return {
    id: '0196a3b2-7c4d-7e5f-8a9b-0c1d2e3f4a5b',
    repository: 'mailer/mailer-node',
    prNumber: 1193,
    prTitle: 'feat(domains): add forge activation methods',
    headSha: '1e4377d0000000000000000000000000000000aa',
    baseRef: 'canary',
    baseSha: '71df7e70000000000000000000000000000000bb',
    state: conclusion === null ? 'testing' : 'ended',
    conclusion,
    reason: conclusion === 'skipped' ? 'nothing_changed' : null,
    checkedAt: checkedAt.toISOString(),
  };
}

describe('checksPerDay', () => {
  it('counts each check under its own conclusion on the local day it opened, within the last 14 days', () => {
    const now = new Date(2026, 10, 15, 16, 0);
    const today = new Date(2026, 10, 15, 9, 30);
    const yesterday = new Date(2026, 10, 14, 23, 50);
    const points = checksPerDay(
      [
        check(today, 'failure'),
        check(today, 'skipped'),
        check(today, 'skipped'),
        check(today, null),
        check(yesterday, 'success'),
        check(yesterday, 'neutral'),
        check(new Date(2026, 10, 1, 12, 0), 'failure'),
      ],
      now,
    );
    expect(points).toHaveLength(14);
    expect(points.at(-1)?.values).toEqual({
      success: 0,
      failure: 1,
      neutral: 0,
      skipped: 2,
    });
    expect(points.at(-2)?.values).toEqual({
      success: 1,
      failure: 0,
      neutral: 1,
      skipped: 0,
    });
    // Nov 1 is 15 days before Nov 15: outside the window.
    expect(
      points.reduce((sum, point) => sum + (point.values.failure ?? 0), 0),
    ).toBe(1);
  });
});
