import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { describe, expect, it } from 'vitest';

import type { RoundDocument } from '../../src/modules/brand-vaults/research/research-service.js';
import { createResearchService } from '../../src/modules/brand-vaults/research/research-service.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * parcelbox-sh.test's CLI is `npm install -g parcelbox` on its homepage, but its
 * vault had no CLI (local chain, 2026-11-09): since round 1 stopped
 * searching npm by the company's name (2026-11-07), nothing asked for the
 * registry documents of the packages the company's own pages install, so
 * the registry reader never gave the CLI its binary and install command.
 * The synthetic homepage puts the pip command at the end of a sentence.
 */
const HOMEPAGE = readFileSync(
  new URL(
    '../fixtures/brand-vaults/parcelboxsh-homepage.html',
    import.meta.url,
  ),
  'utf8',
);
const COMPANY = { name: 'ParcelBox', domain: 'parcelbox-sh.test' };

function blocked(url: string): RoundDocument {
  return {
    source: 'public',
    url,
    finalUrl: url,
    kind: 'homepage',
    status: 'blocked',
    sha256: null,
    captureId: null,
  };
}

describe('registry documents of the packages the company installs', () => {
  // Fails if someone stops asking round 2 for the registry documents of the
  // packages the company's own pages install or run, leaves those packages
  // out of the names the decide step links back, or keeps a sentence's full
  // stop in a package name (`pip install parcelbox-sdk.`).
  it('asks npm and PyPI for the packages parcelbox-sh.test’s homepage installs', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await mkdtemp(join(tmpdir(), 'brand-vault-store-'));
      try {
        const store = await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('readiness'),
          rootDirectory: root,
        });
        const research = createResearchService({
          database: runtime.db,
          store,
          blockedPages: {
            reader: {
              read: (url) =>
                Promise.resolve({ finalUrl: url, markdown: HOMEPAGE }),
            },
            reportFailure: () => undefined,
          },
          findGithubInstallation: () => Promise.resolve(undefined),
          wikidata: { companyItems: () => Promise.resolve(null) },
          addresses: { addressesOf: () => Promise.resolve([]) },
        });
        // The blocked-page read stores the page as a capture the read
        // stage reads like any other.
        const [homepage] = await research.readBlocked({
          company: COMPANY,
          documents: [blocked('https://parcelbox-sh.test/')],
        });
        if (homepage === undefined) throw new Error('no homepage');

        const read = await research.read(
          { orgId: 'unused', workspaceId: 'unused' },
          {
            company: COMPANY,
            documents: [homepage],
            unparsable: () => undefined,
          },
        );

        expect(read.urls.filter(({ kind }) => kind === 'registry')).toEqual([
          { url: 'https://registry.npmjs.org/parcelbox', kind: 'registry' },
          { url: 'https://pypi.org/pypi/parcelbox-sdk/json', kind: 'registry' },
        ]);
        // The registry documents come back in round 2, but the decide step
        // links their packages back with round 1's names (local chain,
        // 2026-11-09: npm:parcelbox's binary and install command were
        // dropped because round 1 named nothing).
        expect(read.namedInOwnDocs).toEqual(['parcelbox', 'parcelbox-sdk']);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
