import { describe, expect, it } from 'vitest';

import {
  mintReadinessWorkerStamp,
  mintSimulationRunToken,
  mintSimulationRunnerStamp,
  verifyAdminStamp,
  verifyReadinessWorkerStamp,
  verifySimulationRunToken,
  verifySimulationRunnerStamp,
} from '../src/index.js';

/**
 * The two formats in this package are different domains.
 *
 * They are only different if the signature says so. Both sign a base64url
 * body and both carry a prefix, so a signature over the body alone is the
 * same signature for either -- and relabelling one as the other keeps it
 * valid. The freshness checks do not catch it: a stamp has no expiry field
 * and a token has no issued-at field, and the comparison against a missing
 * one is `NaN`, which is neither greater nor less than anything. The check
 * runs and enforces nothing.
 *
 * What makes that reachable is configuration, not an attacker: there are four
 * environment names for these two secrets, and one process holds both. A
 * single value wired to all four collapses the domains.
 *
 * What it costs if they collapse: the run token is the one credential
 * untrusted agent code inside a container holds, and a runner stamp opens the
 * routes that hand out other customers' prompt text and mint further tokens.
 */

const shared = 'one-value-an-operator-set-for-both-0123456789';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';
const runnerId = 'runner-a/boot-1';
const now = new Date('2026-09-23T10:00:00.000Z');

const bodyOf = (token: string, prefix: string) => token.slice(prefix.length);

describe('the two token domains, under one shared secret', () => {
  it('will not accept a run token as a runner stamp', () => {
    const runToken = mintSimulationRunToken({
      secret: shared,
      executionId,
      provider: 'anthropic',
      expiresAt: new Date(now.getTime() + 60_000),
    });

    expect(
      verifySimulationRunnerStamp({
        secret: shared,
        stamp: `argus-runner-${bodyOf(runToken, 'sk-argus-')}`,
        now,
        toleranceSeconds: 60,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  it('will not accept a runner stamp as a run token', () => {
    const stamp = mintSimulationRunnerStamp({
      secret: shared,
      runnerId,
      issuedAt: now,
    });

    expect(
      verifySimulationRunToken({
        secret: shared,
        token: `sk-argus-${bodyOf(stamp, 'argus-runner-')}`,
        now,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  // A runner stamp opens the routes that hand out prompt text; a readiness
  // worker reads the open web. The prefix is what keeps the two apart when
  // their secrets are set to one value.
  it('will not accept a runner stamp as a readiness stamp', () => {
    const stamp = mintSimulationRunnerStamp({
      secret: shared,
      runnerId,
      issuedAt: now,
    });

    expect(
      verifyReadinessWorkerStamp({
        secret: shared,
        stamp: `argus-readiness-${bodyOf(stamp, 'argus-runner-')}`,
        now,
        toleranceSeconds: 60,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  // The readiness machine fetches whatever the sites it scans point at; the
  // admin routes read every organization and can disable an account. Its
  // stamp must not open them, relabelled or not.
  it('will not accept a readiness stamp as an admin stamp', () => {
    const stamp = mintReadinessWorkerStamp({
      secret: shared,
      workerId: 'readiness-a',
      issuedAt: now,
    });

    for (const presented of [
      stamp,
      `argus-admin-${bodyOf(stamp, 'argus-readiness-')}`,
    ]) {
      expect(
        verifyAdminStamp({
          secret: shared,
          stamp: presented,
          now,
          toleranceSeconds: 60,
        }).kind,
      ).toBe('invalid');
    }
  });
});
