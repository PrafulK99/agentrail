import { describe, expect, it } from 'vitest';

import {
  mintSimulationRunnerStamp,
  verifySimulationRunnerStamp,
} from '../src/index.js';

/**
 * What stands between anything inside the network and three routes that hand
 * out prompts and run tokens. Each case was watched failing with the
 * behaviour it names removed from `runner-stamp.ts`.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-its-runners';
const runnerId = 'runner-a/0193f8c2-1111-7000-8000-000000000001';
const now = new Date('2026-09-22T10:00:00.000Z');
const toleranceSeconds = 60;

const stamp = (at: Date = now, over?: { secret?: string }) =>
  mintSimulationRunnerStamp({
    secret: over?.secret ?? secret,
    runnerId,
    issuedAt: at,
  });

describe('the runner stamp', () => {
  it('names the host that made it, and never carries the secret', () => {
    const made = stamp();

    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: made,
        now,
        toleranceSeconds,
      }),
    ).toStrictEqual({ kind: 'valid', runnerId });
    expect(made).not.toContain(secret);
    expect(Buffer.from(made, 'utf8').toString('utf8')).not.toContain(secret);
  });

  it('refuses a stamp made with another secret', () => {
    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: stamp(now, { secret: 'a-secret-nobody-here-shares' }),
        now,
        toleranceSeconds,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  it('refuses a name changed after the stamp was made', () => {
    // The runner id is recorded against the attempt. It is data rather than
    // authority, but a caller must not be able to write somebody else's name
    // into our records either.
    const [body, signature] = stamp().slice('argus-runner-'.length).split('.');
    const claims: unknown = JSON.parse(
      Buffer.from(body ?? '', 'base64url').toString('utf8'),
    );
    const forged = `argus-runner-${Buffer.from(
      JSON.stringify({ ...(claims as object), r: 'somebody-elses-host' }),
      'utf8',
    ).toString('base64url')}.${signature ?? ''}`;

    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: forged,
        now,
        toleranceSeconds,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  it('stops working once it is old, which is what a captured one becomes', () => {
    const made = stamp();

    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: made,
        now: new Date(now.getTime() + toleranceSeconds * 1000),
        toleranceSeconds,
      }),
    ).toMatchObject({ kind: 'valid' });

    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: made,
        now: new Date(now.getTime() + (toleranceSeconds + 1) * 1000),
        toleranceSeconds,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'stale' });
  });

  it('tolerates a host whose clock runs fast', () => {
    // Two machines disagree in both directions, and a runner that is thirty
    // seconds ahead is a working host, not an attacker. Refusing it would
    // fail every one of its calls for a reason nobody would find.
    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: stamp(new Date(now.getTime() + 30_000)),
        now,
        toleranceSeconds,
      }),
    ).toMatchObject({ kind: 'valid' });

    expect(
      verifySimulationRunnerStamp({
        secret,
        stamp: stamp(new Date(now.getTime() + 61_000)),
        now,
        toleranceSeconds,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'stale' });
  });

  it('refuses anything that is not one of ours', () => {
    for (const value of [
      '',
      'argus-runner-',
      'argus-runner-onlyonepart',
      `${stamp()}.extra`,
      stamp().replace('argus-runner-', 'sk-argus-'),
    ]) {
      expect(
        verifySimulationRunnerStamp({
          secret,
          stamp: value,
          now,
          toleranceSeconds,
        }),
      ).toMatchObject({ kind: 'invalid' });
    }
  });
});
