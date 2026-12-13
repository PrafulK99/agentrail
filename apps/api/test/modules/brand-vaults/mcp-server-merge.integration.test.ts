import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { storageProfileId, type BlobStore } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { describe, expect, it } from 'vitest';

import { insertCaptures } from '../../../src/modules/brand-vaults/capture-repository.js';
import { insertResearchRun } from '../../../src/modules/brand-vaults/repository.js';
import type { Candidate } from '../../../src/modules/brand-vaults/research/candidate.js';
import { createResearchService } from '../../../src/modules/brand-vaults/research/research-service.js';
import { pluginMcpTarget } from '../../../src/modules/plugin-performance/plugin-registry-service.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * One MCP server, found two ways, on PostgreSQL with the real resolve and
 * decide: research's exact readers key it by its full URL, the profile by
 * host and path. Both land on the full-URL entity, the address plugin
 * connector checks call.
 */

const NOW = new Date('2026-11-21T12:00:00.000Z');
const SERVER = 'https://mcp.jobboard.example.internal/mcp';

async function withStore<T>(work: (store: BlobStore) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'mcp-merge-store-'));
  try {
    return await work(
      await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId('readiness'),
        rootDirectory: root,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('an MCP server found by full URL and by host and path', () => {
  // Fails if someone leaves MCP servers out of the merge, compares their
  // keys with the scheme, or merges onto the host-and-path key: the tool
  // names and the key would sit on two entities, or a plugin linked to the
  // server would be checked at `mcp.jobboard.example.internal/mcp`, which is no URL.
  it('keeps one entity under the full URL, and a plugin linked to it is checked there', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        await runtime.db
          .updateTable('workspaces')
          .set({
            name: 'JobBoard',
            website_url: 'https://jobboard.example.internal',
            normalized_domain: 'jobboard.example.internal',
          })
          .where('id', '=', scope.workspaceId)
          .execute();
        const [card] = await insertCaptures(runtime.db, [
          {
            url: 'https://jobboard.example.internal/.well-known/mcp/server-card.json',
            finalUrl:
              'https://jobboard.example.internal/.well-known/mcp/server-card.json',
            sha256: 'b'.repeat(64),
            fetchedAt: NOW,
          },
        ]);
        if (card === undefined) throw new Error('no capture');
        const source = {
          kind: 'capture' as const,
          captureId: card.id,
          url: card.url,
          origin: 'file' as const,
          excerpt: null,
        };
        const company = {
          kind: 'company' as const,
          key: 'jobboard.example.internal',
        };
        const exact = { kind: 'mcp_server' as const, key: SERVER };
        const profile = {
          kind: 'mcp_server' as const,
          key: 'mcp.jobboard.example.internal/mcp',
        };
        const candidates: Candidate[] = [
          {
            entity: exact,
            attribute: 'belongs_to',
            value: {},
            link: company,
            source,
          },
          {
            entity: exact,
            attribute: 'transport',
            value: {
              kind: 'remote',
              transport: 'streamable-http',
              url: SERVER,
            },
            link: null,
            source,
          },
          {
            entity: profile,
            attribute: 'belongs_to',
            value: {},
            link: company,
            source,
          },
          {
            entity: profile,
            attribute: 'host',
            value: { host: 'mcp.jobboard.example.internal', path: '/mcp' },
            link: null,
            source,
          },
        ];
        const research = createResearchService({
          database: runtime.db,
          store,
          findGithubInstallation: () => Promise.resolve(undefined),
          wikidata: { companyItems: () => Promise.resolve(null) },
          addresses: { addressesOf: () => Promise.resolve([]) },
          now: () => NOW,
        });
        const context = {
          name: 'JobBoard',
          domain: 'jobboard.example.internal',
        };
        const { sameAs } = await research.resolveQuestions(scope, {
          candidates,
          company: context,
          pass: 'lines',
        });
        const runId = '0641ca56-d797-5ab8-bb0c-6bb1e2625d77';
        await insertResearchRun(runtime.db, {
          ...scope,
          runId,
          trigger: 'first_fill',
          inngestRunId: 'owner-run',
          now: NOW,
        });
        await research.decide(scope, {
          company: context,
          candidates,
          sameAs,
          topProduct: null,
          checked: [],
          reads: null,
          ownPageUnread: false,
          researchRunId: runId,
          answered: [],
          listedJobs: [],
          packages: [],
          namedInOwnDocs: [],
          verifiedCompetitorDomains: [],
          homepageUrls: [],
          competitorHomepageNames: [],
        });

        const servers = await runtime.db
          .selectFrom('brand_entities')
          .select(['id', 'key'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('kind', '=', 'mcp_server')
          .execute();
        expect(servers.map(({ key }) => key)).toEqual([SERVER]);

        const plugin = await runtime.db
          .insertInto('plugins')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            name: 'JobBoard',
            platform: 'chatgpt',
            mcp_surface_id: servers[0]?.id ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        expect(
          (await pluginMcpTarget(runtime.db, scope, plugin.id))?.serverUrl,
        ).toBe(SERVER);
      });
    });
  });
});
