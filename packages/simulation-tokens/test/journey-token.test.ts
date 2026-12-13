import { describe, expect, it } from 'vitest';

import {
  mintAgentJourneyToken,
  verifyAgentJourneyToken,
} from '../src/index.js';

/**
 * What the journey report route's admission rests on: a sandbox's token opens
 * its own journey's route, until its time limit, and nothing else does.
 */

const secret = 'the-api-alone-holds-this-journey-report-secret';
const journeyId = '0199a000-1111-7000-8000-000000000001';
const now = new Date('2026-10-12T10:00:00.000Z');
const later = new Date('2026-10-12T10:05:00.000Z');

const mint = (overrides?: { journeyId?: string; expiresAt?: Date }) =>
  mintAgentJourneyToken({
    secret,
    journeyId: overrides?.journeyId ?? journeyId,
    expiresAt: overrides?.expiresAt ?? later,
  });

describe('the agent journey token', () => {
  it.each([
    ['its own journey before its time limit', mint(), journeyId, now, 'valid'],
    [
      'another journey',
      mint({ journeyId: '0199a000-1111-7000-8000-000000000002' }),
      journeyId,
      now,
      'journey',
    ],
    ['its time limit reached', mint(), journeyId, later, 'expired'],
    [
      'another secret',
      mintAgentJourneyToken({
        secret: 'not-the-api-secret',
        journeyId,
        expiresAt: later,
      }),
      journeyId,
      now,
      'signature',
    ],
    ['something appended', `${mint()}.x`, journeyId, now, 'malformed'],
  ] as const)('%s: %s', (_case, token, forJourney, at, expected) => {
    const verified = verifyAgentJourneyToken({
      secret,
      token,
      journeyId: forJourney,
      now: at,
    });
    expect(verified.kind === 'valid' ? 'valid' : verified.reason).toBe(
      expected,
    );
  });
});
