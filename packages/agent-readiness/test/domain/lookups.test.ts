import { expect, it } from 'vitest';
import type {
  ReadinessLookups,
  ReadinessResult,
} from '@agentrail/readiness-contracts';

import {
  failedLookups,
  scoreScan,
  unansweredLookups,
} from '../../src/index.js';
import { readFixture } from '../support/read-fixture.js';
import { siteFacts } from '../support/site-facts.js';

const subject = { domain: 'example.com', brand: 'example' };

const scored = (lookups: ReadinessLookups) =>
  scoreScan({
    bundle: readFixture('foundations/complete'),
    siteFacts: siteFacts(),
    checkAnswers: null,
    lookups,
  });

const discovery = (result: ReadinessResult) =>
  result.layers.find((layer) => layer.id === 'discovery')!;

const withReason = (result: ReadinessResult, reasonCode: string) =>
  result.checks.filter((c) => c.reasonCode === reasonCode).map((c) => c.id);

// Fails if someone scores a scan made without lookups as if each had failed:
// `unansweredLookups` marking its sources failed again, or `lookup.not_asked`
// leaving UNCOUNTED_REASONS, puts the lookup checks back into Discovery at
// none of their points.
it('leaves the lookups a scan never asked out of its score, and counts the failed ones', () => {
  const failed = scored(
    failedLookups(subject, 'the company to look up could not be named'),
  );
  const local = scored(
    unansweredLookups(subject, 'not looked up: scanned on this machine'),
  );

  // The same checks need a lookup either way; only the reason differs.
  const unread = withReason(failed, 'lookup.failed');
  expect(unread).toContain('brand-search-accuracy');
  expect(withReason(local, 'lookup.not_asked')).toEqual(unread);
  expect(withReason(local, 'lookup.failed')).toEqual([]);

  // Asked and failed, they count at none of their points; never asked, they
  // leave Discovery: nothing is lost that was earned, only what was not asked.
  expect(discovery(local).earned).toBe(discovery(failed).earned);
  expect(discovery(local).possible).toBeLessThan(discovery(failed).possible);
  expect(local.score).toBeGreaterThan(failed.score!);
});
