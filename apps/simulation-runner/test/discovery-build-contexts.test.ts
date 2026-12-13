import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { missingDiscoveryBuilds } from './support/prebuilt-image.js';

it('rebuilds contracts when a previous build lacks the JSON Lines entry point', async () => {
  const root = await mkdtemp(join(tmpdir(), 'discovery-build-'));
  const tokens = join(root, 'tokens');
  const readiness = join(root, 'readiness');
  const contracts = join(root, 'contracts');
  try {
    for (const pkg of [tokens, readiness, contracts]) {
      await mkdir(join(pkg, 'dist'), { recursive: true });
      await writeFile(join(pkg, 'dist/index.js'), '');
    }
    expect(missingDiscoveryBuilds(tokens, readiness, contracts)).toEqual([
      contracts,
    ]);
    await writeFile(join(contracts, 'dist/json-lines.js'), '');
    expect(missingDiscoveryBuilds(tokens, readiness, contracts)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
