import { describe, expect, it } from 'vitest';

import {
  feedbackReportJsonSchema,
  feedbackReportMetadataSchema,
} from '../src/index.js';

describe('feedback report metadata', () => {
  it('counts its 2 KB limit in UTF-8 bytes, not characters', () => {
    // 1,500 characters, 4,500 bytes: more than the database holds.
    const metadata = {
      a: '中'.repeat(500),
      b: '中'.repeat(500),
      c: '中'.repeat(500),
    };
    expect(feedbackReportMetadataSchema.safeParse(metadata).success).toBe(
      false,
    );
  });

  it.each([1e308, -1e21, 1e-7])(
    'refuses %s, a number PostgreSQL would write out in full',
    (value) => {
      expect(feedbackReportMetadataSchema.safeParse({ a: value }).success).toBe(
        false,
      );
    },
  );

  it.each([
    ['a value', { plan: 'pro\uD800' }],
    ['a key', { 'plan\uDC00': 'pro' }],
  ])(
    'refuses half a surrogate pair in %s, which jsonb cannot hold',
    (_where, metadata) => {
      expect(feedbackReportMetadataSchema.safeParse(metadata).success).toBe(
        false,
      );
    },
  );
});

describe('feedback report schema', () => {
  // Agents read the published schema; the test switch is the customer's own,
  // so no agent is told it can hide a report from the counts.
  it('publishes the report without the test switch the endpoint takes', () => {
    const published = feedbackReportJsonSchema() as {
      properties: Record<string, unknown>;
    };
    expect(Object.keys(published.properties)).not.toContain('test');
  });
});
