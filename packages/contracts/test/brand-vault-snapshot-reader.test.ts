import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { readBrandVaultSnapshot } from '../src/index.js';

/**
 * A version 1 snapshot from a local research chain on Buildrunner, the
 * committed fixture vault-diff's tests read. Stored versions are never
 * rewritten, so every reader gets them through `readBrandVaultSnapshot`.
 */
const buildrunner: unknown = JSON.parse(
  readFileSync(
    new URL(
      '../../../apps/api/test/fixtures/brand-vaults/buildrunner-snapshot-local-chain.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

describe('readBrandVaultSnapshot', () => {
  it('reads a stored version 1 snapshot as version 2 with every fact kept', () => {
    const read = readBrandVaultSnapshot(buildrunner);
    const stored = buildrunner as {
      company: Record<string, unknown>;
      products: Record<string, unknown>[];
      competitors: unknown[];
    };

    expect(read.schemaVersion).toBe(2);
    expect(read.company).toEqual({ ...stored.company, situations: [] });
    expect(read.products).toEqual(
      stored.products.map((product) => ({ ...product, situations: [] })),
    );
    expect(read.competitors).toEqual(stored.competitors);
  });

  it('returns a version 2 snapshot as it is', () => {
    const version2 = readBrandVaultSnapshot(buildrunner);
    expect(readBrandVaultSnapshot(version2)).toEqual(version2);
  });
});
