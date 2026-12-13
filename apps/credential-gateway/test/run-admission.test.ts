import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { admitProbe, admitRun } from '../src/admission/run-admission.js';

/**
 * Who is calling, and what they are asking for.
 *
 * Every case here was watched failing with the behaviour it names removed
 * from `run-admission.ts`.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';
const now = new Date('2026-09-22T10:00:00.000Z');
const token = mintSimulationRunToken({
  secret,
  executionId,
  provider: 'openai',
  expiresAt: new Date('2026-09-22T10:35:00.000Z'),
});

describe('admitting a call from a container', () => {
  it('refuses a path that is not ours, separately from a bad token', () => {
    // A misconfigured base URL and a rejected run are different problems and
    // an operator has to see which one happened.
    for (const url of ['/v1/messages', '/', '', `/r/${token}`, '/r/']) {
      expect(admitRun({ secret, url, now })).toStrictEqual({
        kind: 'refused',
        reason: 'unmounted',
      });
    }
  });
});

describe('recognising an image probe', () => {
  it('takes `/r/<token>` itself as a probe, and nothing a provider could be asked', () => {
    // A probe is answered and never forwarded, so a call mistaken for one is
    // a call the agent never gets an answer from.
    for (const url of [`/r/${token}`, `/r/${token}/`]) {
      expect(admitProbe({ secret, url, now })).toStrictEqual({
        kind: 'admitted',
        executionId,
        provider: 'openai',
        upstreamPath: '',
        expiresAt: new Date('2026-09-22T10:35:00.000Z'),
      });
    }
    for (const url of [
      `/r/${token}/v1/responses`,
      `/r/${token}?probe=1`,
      `/r/${token}//`,
      '/r/',
      '/health',
    ]) {
      expect(admitProbe({ secret, url, now })).toBeUndefined();
    }
  });
});
