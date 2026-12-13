import { DatabaseUnavailableError } from '@agentrail/db';
import { describe, expect, it, vi } from 'vitest';
import { createSourceCache } from '../../src/modules/journey-ingest/source-cache.js';

function fixture() {
  let now = 0;
  const read = vi.fn<(_hash: string) => Promise<{ id: string } | undefined>>();
  const reportFailure = vi.fn();
  const authenticate = createSourceCache(read, () => now, reportFailure);
  const advance = (ms: number) => {
    now += ms;
  };
  return { read, reportFailure, authenticate, advance };
}

describe('journey source cache', () => {
  it('fails if someone renews the stale deadline on an outage or refuses a known source before that deadline', async () => {
    const { read, reportFailure, authenticate, advance } = fixture();
    const source = { id: 'source' };
    read.mockResolvedValueOnce(source);
    await expect(authenticate('known')).resolves.toEqual(source);

    const outage = new DatabaseUnavailableError('database unreachable');
    read.mockRejectedValue(outage);
    advance(30_000);
    await expect(authenticate('known')).resolves.toEqual(source);
    advance(569_999);
    await expect(authenticate('known')).resolves.toEqual(source);
    advance(1);
    await expect(authenticate('known')).rejects.toBe(outage);
    expect(reportFailure).toHaveBeenCalledWith(outage);
  });

  it('fails if someone reads unknown secrets repeatedly or serves a revoked source after the 30-second TTL', async () => {
    const { read, authenticate, advance } = fixture();
    const source = { id: 'source' };
    read.mockResolvedValueOnce(source).mockResolvedValue(undefined);
    await expect(authenticate('known')).resolves.toEqual(source);
    await expect(authenticate('unknown')).resolves.toBeNull();
    advance(29_999);
    await expect(authenticate('known')).resolves.toEqual(source);
    await expect(authenticate('unknown')).resolves.toBeNull();
    expect(read.mock.calls).toEqual([['known'], ['unknown']]);
    advance(1);
    await expect(authenticate('known')).resolves.toBeNull();
  });

  it('fails if someone serves a stale source after a non-transient database error', async () => {
    const { read, authenticate, advance } = fixture();
    read.mockResolvedValueOnce({ id: 'source' });
    await authenticate('known');
    advance(30_000);
    const failure = new Error('bad query');
    read.mockRejectedValue(failure);
    await expect(authenticate('known')).rejects.toBe(failure);
  });
});
