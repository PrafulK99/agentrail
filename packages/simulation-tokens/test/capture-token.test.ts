import { describe, expect, it } from 'vitest';

import {
  mintAttemptToken,
  mintCaptureToken,
  verifyCaptureToken,
} from '../src/index.js';

/**
 * What a Brand Vault capture's routes rest on: the token the sandbox's
 * network puts on them opens its own capture request's routes, and nothing
 * else does — an attempt token signed with the same secret included.
 */

const secret = 'the-api-alone-holds-this-discovery-secret';
const captureRequestId = '0195a1c0-3333-7000-8000-0000000000c1';
const now = new Date('2026-11-20T10:00:00.000Z');
const later = new Date('2026-11-20T10:20:00.000Z');
const orgId = '0195a1c0-1111-7000-8000-00000000000a';
const workspaceId = '0195a1c0-1111-7000-8000-0000000000b1';

const mint = (requestId = captureRequestId) =>
  mintCaptureToken({
    secret,
    captureRequestId: requestId,
    orgId,
    workspaceId,
    expiresAt: later,
  });

describe('the Brand Vault capture token', () => {
  it.each([
    ['its own request before its expiry', mint(), now, 'valid'],
    [
      'another request',
      mint('0195a1c0-3333-7000-8000-0000000000c2'),
      now,
      'request',
    ],
    ['its expiry reached', mint(), later, 'expired'],
  ] as const)('%s', (_case, token, at, expected) => {
    const verified = verifyCaptureToken({
      secret,
      token,
      captureRequestId,
      now: at,
    });
    expect(verified.kind === 'valid' ? 'valid' : verified.reason).toBe(
      expected,
    );
  });

  // Both are signed with brand discovery's one secret; the prefix inside the
  // signature is all that keeps an attempt's sandbox off a capture's routes.
  it('will not accept an attempt token relabelled as a capture token', () => {
    const attempt = mintAttemptToken({
      secret,
      attemptId: captureRequestId,
      orgId,
      workspaceId,
      expiresAt: later,
    });
    expect(
      verifyCaptureToken({
        secret,
        token: `argus-capture-${attempt.slice('argus-attempt-'.length)}`,
        captureRequestId,
        now,
      }),
    ).toEqual({ kind: 'invalid', reason: 'signature' });
  });
});
