import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { describe, expect, it } from 'vitest';

import type { RoundDocument } from '../../src/modules/brand-vaults/research/research-service.js';
import { createResearchService } from '../../src/modules/brand-vaults/research/research-service.js';
import {
  BlockedPageError,
  type BlockedPageReader,
} from '../../src/ports/blocked-pages.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * Buildrunner's docs host refused our collector on every page (local
 * research, 2026-11-08: each docs.buildrunner.test URL came back `blocked`),
 * so its documented steps were never read. A blocked page on the company's
 * own domain is read through the blocked-page reader and stored as a
 * capture. The reader here is a typed fake that returns the captured
 * quickstart (Firecrawl, 2026-11-07, the decision F test).
 */
const QUICKSTART = readFileSync(
  new URL(
    '../fixtures/brand-vaults/buildrunner-docs-pages.txt',
    import.meta.url,
  ),
  'utf8',
);
const COMPANY = { name: 'Buildrunner', domain: 'buildrunner.test' };

function blocked(url: string, kind = 'page'): RoundDocument {
  return {
    source: 'public',
    url,
    finalUrl: url,
    kind,
    status: 'blocked',
    sha256: null,
    captureId: null,
  };
}

describe('blocked pages', () => {
  // Fails if someone drops the blocked-page read, reads another company's
  // blocked page through it, or keeps a page context.dev refused blocked
  // without reporting why (a refused key looks the same). Fails too if
  // someone narrows it back to the company's own pages for a page research
  // cited, or stops recording that context.dev read it (outside research
  // LLD O5).
  it('reads the company’s own blocked page and stores it as a capture', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await mkdtemp(join(tmpdir(), 'brand-vault-store-'));
      try {
        const store = await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('readiness'),
          rootDirectory: root,
        });
        const asked: string[] = [];
        const reported: string[] = [];
        const reader: BlockedPageReader = {
          read: (url) => {
            asked.push(url);
            if (url.endsWith('/gone'))
              return Promise.reject(
                new BlockedPageError(
                  false,
                  'context.dev could not read it',
                  null,
                ),
              );
            return Promise.resolve({ finalUrl: url, markdown: QUICKSTART });
          },
        };
        const research = createResearchService({
          database: runtime.db,
          store,
          blockedPages: {
            reader,
            reportFailure: (error) => reported.push(error.failure),
          },
          findGithubInstallation: () => Promise.resolve(undefined),
          wikidata: { companyItems: () => Promise.resolve(null) },
          addresses: { addressesOf: () => Promise.resolve([]) },
        });
        const quickstart =
          'https://docs.buildrunner.test/introduction/quickstart';
        const comparison =
          'https://dockyard-dev.test/blog/buildrunner-vs-dockyard';
        const [read, gone, competitor, cited] = await research.readBlocked({
          company: COMPANY,
          documents: [
            blocked(quickstart),
            blocked('https://docs.buildrunner.test/gone'),
            blocked('https://dockyard-dev.test/docs'),
            blocked(comparison, 'cited'),
          ],
        });

        expect(asked).toEqual([
          quickstart,
          'https://docs.buildrunner.test/gone',
          comparison,
        ]);
        expect(read).toMatchObject({ url: quickstart, status: 'read' });
        if (read?.source !== 'public' || read.captureId === null)
          throw new Error('the quickstart was not stored as a capture');
        const capture = await runtime.db
          .selectFrom('brand_captures')
          .select(['url', 'sha256', 'read_by'])
          .where('id', '=', read.captureId)
          .executeTakeFirstOrThrow();
        expect(capture).toEqual({
          url: quickstart,
          sha256: read.sha256,
          read_by: 'context_dev',
        });
        expect(cited).toMatchObject({ url: comparison, status: 'read' });
        expect(await research.pageText(read, 'unused')).toContain(
          'runs-on: buildrunner-2vcpu-ubuntu-2404',
        );
        expect(gone?.status).toBe('blocked');
        expect(reported).toEqual(['context.dev could not read it']);
        expect(competitor?.status).toBe('blocked');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  // Fails if someone drops the copy read of a wording page our read could not
  // use, or stores it without saying Exa read it (outside research LLD O5,
  // edge case 11).
  it('reads a wording page through the search provider’s copy', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await mkdtemp(join(tmpdir(), 'brand-vault-store-'));
      try {
        const store = await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('readiness'),
          rootDirectory: root,
        });
        const asked: string[][] = [];
        const forum = 'https://github.com/orgs/community/discussions/1';
        const gone = 'https://www.reddit.test/r/devops/comments/2';
        const research = createResearchService({
          database: runtime.db,
          store,
          pageCopies: {
            read: (urls) => {
              asked.push([...urls]);
              return Promise.resolve([
                { url: forum, text: QUICKSTART },
                { url: gone, failure: 'CRAWL_HTTP_403' },
              ]);
            },
          },
          findGithubInstallation: () => Promise.resolve(undefined),
          wikidata: { companyItems: () => Promise.resolve(null) },
          addresses: { addressesOf: () => Promise.resolve([]) },
        });
        const copied = await research.readWordingCopies({
          urls: [forum, gone],
        });

        expect(asked).toEqual([[forum, gone]]);
        expect(copied).toEqual([
          expect.objectContaining({
            url: forum,
            kind: 'wording_copy',
            status: 'read',
          }),
        ]);
        const [copy] = copied;
        if (copy?.source !== 'public' || copy.captureId === null)
          throw new Error('the copy was not stored as a capture');
        const capture = await runtime.db
          .selectFrom('brand_captures')
          .select(['url', 'read_by'])
          .where('id', '=', copy.captureId)
          .executeTakeFirstOrThrow();
        expect(capture).toEqual({ url: forum, read_by: 'exa' });
        expect(await research.pageText(copy, 'unused')).toContain(
          'runs-on: buildrunner-2vcpu-ubuntu-2404',
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
