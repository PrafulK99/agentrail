import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobStore } from '@agentrail/blob-storage';
import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { DatabaseRuntime } from '@agentrail/db';
import { linkMarker, mintMarker } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { createReadinessExecutionService } from '../../src/modules/agent-readiness/execution-service.js';
import {
  captureKey,
  insertCaptureRequest,
} from '../../src/modules/brand-vaults/capture-repository.js';
import {
  ensureEntities,
  insertFacts,
} from '../../src/modules/brand-vaults/repository.js';
import { entityIdentity } from '../../src/modules/brand-vaults/research/candidate.js';
import { createResearchService } from '../../src/modules/brand-vaults/research/research-service.js';
import { writeBlobOnce } from '../../src/modules/brand-vaults/snapshot-reader.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * A customer running Agentrail's edge serves research pages whose links
 * carry markers minted for research's own visit (prod review, 2026-11-18:
 * 17 of 21 of one workspace's answer URLs, and from its workflows 8 of 14
 * simulation prompts). Here the collector reads such a page through a real
 * capture request, report and blob store, as a run that began before
 * research took markers off would have asked for it: at a marked address.
 */

const NOW = new Date('2026-11-18T12:00:00.000Z');
const MARKER = mintMarker(Uint8Array.from([9, 1, 8, 2, 7, 3, 6, 4]));
const FIRST = linkMarker(MARKER, 0);
const NEXT_RUN_ID = '019a0000-0000-7000-8000-0000000000d9';
/** The markers the edge mints for the next visit to the same page. */
const NEXT_MARKER = mintMarker(Uint8Array.from([4, 6, 3, 7, 2, 8, 1, 9]));

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

function llmsTxt(domain: string, marked: boolean, marker = MARKER): string {
  const lane = (link: number) =>
    marked ? `?h=${linkMarker(marker, link)}` : '';
  // A host the edge marks in the path, for an API an extra parameter breaks.
  const prefix = (link: number) =>
    marked ? `/h/${linkMarker(marker, link)}` : '';
  return [
    '# Example',
    `- [Quickstart](https://${domain}/docs/quickstart${lane(0)}): start here`,
    `- [API reference](https://${domain}/openapi.json${lane(1)}): every endpoint`,
    `- [Search](https://${domain}/search?h=2): the site's own \`h\``,
    `Run \`curl https://api.${domain}/v1/emails${lane(2)}\` to send.`,
    `Or \`curl https://bulk.${domain}${prefix(3)}/v1/batches\` to send many.`,
  ].join('\n');
}

/** One capture round of a first fill, read and reported by the collector. */
async function capturedRound(
  runtime: DatabaseRuntime,
  store: BlobStore,
  graph: Graph,
) {
  const domain = graph.workspace.normalized_domain;
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const run = await runtime.db
    .insertInto('brand_research_runs')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      trigger: 'first_fill',
      started_at: NOW,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const asked = [
    { url: `https://${domain}/llms.txt?h=${FIRST}`, kind: 'llms_txt' },
  ];
  const request = await insertCaptureRequest(runtime.db, {
    ...scope,
    researchRunId: run.id,
    urls: asked,
    now: NOW,
  });
  const body = Buffer.from(llmsTxt(domain, true), 'utf8');
  const sha256 = createHash('sha256').update(body).digest('hex');
  await writeBlobOnce(store, {
    key: captureKey(sha256),
    body,
    mediaType: 'text/markdown',
  });
  const execution = createReadinessExecutionService({
    capturePath: 'worker',
    database: runtime.db,
    publisher: { publish: () => Promise.resolve() },
    endedPublisher: { publish: () => Promise.resolve() },
    capturePublisher: { publish: () => Promise.resolve() },
    now: () => NOW,
  });
  await execution.claim({
    workerId: 'worker-a',
    capacity: 1,
    claimKey: randomUUID(),
  });
  await execution.reportCapture({
    workerId: 'worker-a',
    captureRequestId: request.id,
    results: asked.map(({ url }) => ({
      url,
      finalUrl: url,
      status: 'read' as const,
      sha256,
    })),
  });
  const research = createResearchService({
    database: runtime.db,
    store,
    findGithubInstallation: () => Promise.resolve(undefined),
    wikidata: { companyItems: () => Promise.resolve(null) },
    addresses: { addressesOf: () => Promise.resolve([]) },
    now: () => NOW,
  });
  const round = await research.readCaptureRound(
    { ...scope, requestId: request.id },
    asked,
  );
  if (round.kind !== 'ended') throw new Error(`the round is ${round.kind}`);
  return { domain, scope, runId: run.id, research, documents: round.documents };
}

async function withStore(callback: (store: BlobStore) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'brand-vault-markers-'));
  try {
    await callback(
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

describe('edge markers in what research reads', () => {
  // Fails if someone reads a captured page's text, or keeps its address,
  // as the collector stored it, a `'path'` host's `/h/` prefix included: the next round would ask for the marked
  // links, which the collector sends back, and every fact, quote and
  // workflow drawn from the page would carry them. Fails too if the
  // addresses lose their markers before the capture row is found by the
  // address it was stored under.
  it('reads a page the edge marked for its visit, and its address, without the markers', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const { domain, scope, research, documents } = await capturedRound(
          runtime,
          store,
          graph,
        );
        const [document] = documents;
        if (document?.source !== 'public')
          throw new Error('the round read no public document');

        expect(document).toMatchObject({
          url: `https://${domain}/llms.txt`,
          finalUrl: `https://${domain}/llms.txt`,
          kind: 'llms_txt',
          status: 'read',
        });
        expect(document.captureId).not.toBeNull();
        expect(await research.pageText(document, scope.workspaceId)).toBe(
          llmsTxt(domain, false),
        );
        // The company is its registrable domain, as begin names it.
        const company = {
          name: graph.workspace.name,
          domain:
            registrableDomain(document.url, { privateSuffixes: true }) ??
            domain,
        };
        const unparsable = (error: Error) => {
          throw error;
        };
        // Its links are the docs' key pages, stored as facts.
        const read = await research.read(scope, {
          company,
          documents,
          unparsable,
        });
        expect(
          read.candidates.flatMap(({ attribute, value }) =>
            attribute === 'key_page' ? [value.url] : [],
          ),
        ).toEqual([
          `https://${domain}/docs/quickstart`,
          `https://${domain}/openapi.json`,
          `https://${domain}/search?h=2`,
        ]);
        // Its OpenAPI document is the next round's.
        const next = await research.discover(scope, {
          company,
          documents,
          alreadyAsked: [document.url],
          extra: [],
          unparsable,
        });
        expect(next.map(({ url }) => url)).toEqual([
          `https://${domain}/openapi.json`,
        ]);
      });
    });
  });

  // Fails if someone seeds a weekly run with the newest full run's
  // addresses as that run asked for them: a run before research took
  // markers off asked for marked ones, and asking again sends the marker
  // back from our own collector every week.
  it('asks a weekly run for what the last full run read, without the markers it was asked at', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const { domain, scope, runId, research, documents } =
          await capturedRound(runtime, store, graph);
        await research.endRun({ ...scope, runId }, documents);

        const begun = await research.begin(
          scope,
          { trigger: 'weekly' },
          NEXT_RUN_ID,
          'owner-run',
        );

        if (begun.kind !== 'started') throw new Error('the run is waiting');
        expect(begun.start.newestFullRunReadUrls).toEqual([
          { url: `https://${domain}/llms.txt`, kind: 'llms_txt' },
        ]);
      });
    });
  });

  // Fails if someone seeds the daily change check with a stored fact's
  // description file as stored: a fact drawn from a marked page before
  // research took markers off would have our collector send that marker
  // back every day until a full run retires the fact.
  it('asks a change run for a stored description file without its marker', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const domain = graph.workspace.normalized_domain;
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const api = { kind: 'api' as const, key: domain };
      const ids = await ensureEntities(runtime.db, {
        ...scope,
        entities: [api],
        now: NOW,
      });
      const entityId = ids.get(entityIdentity(api));
      if (entityId === undefined) throw new Error('the API entity is missing');
      await insertFacts(runtime.db, {
        ...scope,
        facts: [
          {
            entityId,
            linkEntityId: null,
            finding: {
              entity: api,
              attribute: 'description_file',
              value: {
                url: `https://${domain}/openapi.json?h=${FIRST}`,
                format: 'openapi',
              },
              link: null,
            },
          },
        ],
        now: NOW,
      });
      const research = createResearchService({
        database: runtime.db,
        store: {} as BlobStore,
        findGithubInstallation: () => Promise.resolve(undefined),
        wikidata: { companyItems: () => Promise.resolve(null) },
        addresses: { addressesOf: () => Promise.resolve([]) },
        now: () => NOW,
      });

      const begun = await research.begin(
        scope,
        { trigger: 'change' },
        NEXT_RUN_ID,
        'owner-run',
      );

      if (begun.kind !== 'started') throw new Error('the run is waiting');
      expect(begun.start.seed).toEqual([
        { url: `https://${domain}/openapi.json`, kind: 'change_file' },
      ]);
    });
  });

  // Fails if someone compares a page behind the edge by its bytes, or by
  // its text as stored: every visit mints new markers, so the daily change
  // check would research the whole site again every day (LLD §7), and every
  // list question would be asked again on every run (R9). Fails too if a
  // page whose text moved reads as unchanged, or if a stored read that is
  // no public capture (a GitHub file at the address) fails the run.
  it('reads a page read again with new markers as unchanged, and one whose text moved as changed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const { domain, scope, research, documents } = await capturedRound(
          runtime,
          store,
          graph,
        );
        const [stored] = documents;
        if (stored?.source !== 'public' || stored.sha256 === null)
          throw new Error('the round read no public document');
        /** The page as the collector reads it on the next visit. */
        const readAgain = async (text: string) => {
          const body = Buffer.from(text, 'utf8');
          const sha256 = createHash('sha256').update(body).digest('hex');
          await writeBlobOnce(store, {
            key: captureKey(sha256),
            body,
            mediaType: 'text/markdown',
          });
          return { ...stored, sha256 };
        };
        const remarked = await readAgain(llmsTxt(domain, true, NEXT_MARKER));
        const edited = await readAgain(
          `${llmsTxt(domain, true, NEXT_MARKER)}\n- [Pricing](https://${domain}/pricing): plans`,
        );
        const unchanged = (document: typeof stored, storedSha256: string) =>
          research.unchangedPages(scope, [{ document, storedSha256 }]);

        expect(remarked.sha256).not.toBe(stored.sha256);
        expect(await unchanged(remarked, stored.sha256)).toEqual([stored.url]);
        expect(await unchanged(edited, stored.sha256)).toEqual([]);
        expect(await unchanged(remarked, 'a'.repeat(64))).toEqual([]);
      });
    });
  });
});
