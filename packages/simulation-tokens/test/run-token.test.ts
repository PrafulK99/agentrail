import { describe, expect, it } from 'vitest';

import {
  mintSimulationRunToken,
  verifySimulationRunToken,
} from '../src/index.js';

/**
 * What the credential gateway's admission rests on. Each case below was
 * watched failing with the behaviour it names removed from `run-token.ts`; a
 * test that passes against broken production code is what forced a second
 * review round on increment 2.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-1111-7000-8000-000000000001';
const now = new Date('2026-09-22T10:00:00.000Z');
const later = new Date('2026-09-22T10:30:00.000Z');

const mint = (overrides?: {
  secret?: string;
  provider?: string;
  expiresAt?: Date;
}) =>
  mintSimulationRunToken({
    secret: overrides?.secret ?? secret,
    executionId,
    provider: overrides?.provider ?? 'openai',
    expiresAt: overrides?.expiresAt ?? later,
  });

describe('the simulation run token', () => {
  it('returns the execution and provider it was minted for', () => {
    expect(
      verifySimulationRunToken({ secret, token: mint(), now }),
    ).toStrictEqual({
      kind: 'valid',
      claims: { executionId, provider: 'openai', expiresAt: later },
    });
  });

  it('survives a URL path and a credential header unchanged', () => {
    // Both are measured carriers: the path, because Claude Code opens a
    // connection with a request that has no credential header at all and
    // could not otherwise be attributed to a run, and the header, because
    // that is where an agent puts what it was handed.
    const token = mint();

    expect(token).toMatch(/^sk-argus-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(encodeURIComponent(token)).toBe(token);
  });

  it('refuses a token signed with another secret', () => {
    expect(
      verifySimulationRunToken({
        secret,
        token: mint({ secret: 'a-different-secret-entirely' }),
        now,
      }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  it('refuses claims edited after they were signed', () => {
    // The whole reason for a signature: the container holds its own token and
    // can read the provider and the expiry straight out of it.
    const token = mint({ provider: 'openai' });
    const [body, signature] = token.slice('sk-argus-'.length).split('.');
    const claims: unknown = JSON.parse(
      Buffer.from(body ?? '', 'base64url').toString('utf8'),
    );
    expect(claims).toMatchObject({ p: 'openai', e: executionId });

    const forged = `sk-argus-${Buffer.from(
      JSON.stringify({ ...(claims as object), p: 'anthropic' }),
      'utf8',
    ).toString('base64url')}.${signature ?? ''}`;

    expect(
      verifySimulationRunToken({ secret, token: forged, now }),
    ).toStrictEqual({ kind: 'invalid', reason: 'signature' });
  });

  it('refuses a token that has expired, to the millisecond', () => {
    const token = mint({ expiresAt: later });

    expect(
      verifySimulationRunToken({
        secret,
        token,
        now: new Date(later.getTime() - 1),
      }),
    ).toMatchObject({ kind: 'valid' });

    expect(
      verifySimulationRunToken({ secret, token, now: later }),
    ).toStrictEqual({ kind: 'invalid', reason: 'expired' });
  });

  it('gives one credential exactly one spelling', () => {
    // A real token with anything appended after a second dot is still a real
    // token's signature over a real token's body. Nothing else rejects it.
    expect(
      verifySimulationRunToken({ secret, token: `${mint()}.anything`, now }),
    ).toStrictEqual({ kind: 'invalid', reason: 'malformed' });

    // Node decodes base64url leniently, so each of these decodes to the real
    // signature's bytes: junk appended, which it skips, or the last
    // character's two unused low bits changed, which it drops.
    const token = mint();
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(token.slice(-1));
    for (const spelling of [
      `${token}=`,
      `${token}%`,
      `${token}!!!!`,
      ...[1, 2, 3].map(
        (bits) => `${token.slice(0, -1)}${alphabet.charAt(last | bits)}`,
      ),
    ]) {
      expect(
        verifySimulationRunToken({ secret, token: spelling, now }),
      ).toStrictEqual({ kind: 'invalid', reason: 'malformed' });
    }
  });

  it('refuses anything that is not one of ours', () => {
    const body = mint().slice('sk-argus-'.length).split('.')[0] ?? '';

    for (const token of [
      '',
      'sk-ant-api03-a-real-looking-provider-key',
      'sk-argus-',
      `sk-argus-${body}`,
      mint().replace('sk-argus-', 'sk-argos-'),
    ]) {
      expect(verifySimulationRunToken({ secret, token, now })).toMatchObject({
        kind: 'invalid',
      });
    }
  });
});
