import { describe, expect, it } from 'vitest';

import { mintAttemptToken, verifyAttemptToken } from '../src/index.js';

/**
 * What a brand discovery attempt's routes rest on: the token the sandbox's
 * network puts on them opens its own attempt's routes, until its expiry, and
 * nothing else does.
 */

const secret = 'the-api-alone-holds-this-attempt-secret';
const attemptId = '0195a1c0-2222-7000-8000-0000000000a7';
const now = new Date('2026-11-20T10:00:00.000Z');
const later = new Date('2026-11-20T10:20:00.000Z');
const orgId = '0195a1c0-1111-7000-8000-00000000000a';
const workspaceId = '0195a1c0-1111-7000-8000-0000000000b1';

const mint = (overrides?: { attemptId?: string; workspaceId?: string }) =>
  mintAttemptToken({
    secret,
    attemptId: overrides?.attemptId ?? attemptId,
    orgId,
    workspaceId: overrides?.workspaceId ?? workspaceId,
    expiresAt: later,
  });

describe('the brand discovery attempt token', () => {
  it.each([
    ['its own attempt before its expiry', mint(), now, 'valid'],
    [
      'another attempt',
      mint({ attemptId: '0195a1c0-2222-7000-8000-0000000000a8' }),
      now,
      'attempt',
    ],
    ['its expiry reached', mint(), later, 'expired'],
  ] as const)('%s: %s', (_case, token, at, expected) => {
    const verified = verifyAttemptToken({ secret, token, attemptId, now: at });
    expect(verified.kind === 'valid' ? 'valid' : verified.reason).toBe(
      expected,
    );
  });

  it("answers the scope it was minted for, never another workspace's", () => {
    const other = '0195a1c0-1111-7000-8000-0000000000b2';
    const verified = verifyAttemptToken({
      secret,
      token: mint({ workspaceId: other }),
      attemptId,
      now,
    });
    expect(verified).toEqual({
      kind: 'valid',
      attemptId,
      orgId,
      workspaceId: other,
    });
  });
});
