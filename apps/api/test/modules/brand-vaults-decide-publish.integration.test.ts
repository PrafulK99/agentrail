import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  blobKey,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { brandVaultSnapshotSchema } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { simulationAgentBuilder } from '../support/simulation-builders.js';
import { accessContextService } from '../../src/access/access-context-service.js';
import { ConflictError } from '../../src/errors/index.js';
import {
  captureKey,
  insertCaptureRequest,
  insertCaptures,
} from '../../src/modules/brand-vaults/capture-repository.js';
import {
  entityIdentity,
  type Candidate,
  type CompanyContext,
} from '../../src/modules/brand-vaults/research/candidate.js';
import {
  attemptChecked,
  codeChecked,
  modelChecked,
  modelCheckedFor,
  readsDocument,
} from '../../src/modules/brand-vaults/research/decider.js';
import {
  BrandVaultRunEndedError,
  BrandVaultWorkspaceMissingError,
  createResearchService,
  RESEARCH_STOPPED_CAUSE,
  type RoundDocument,
} from '../../src/modules/brand-vaults/research/research-service.js';
import {
  endResearchRun,
  hasOtherResearchRunInProgress,
  insertResearchRun,
} from '../../src/modules/brand-vaults/repository.js';
import { createBrandVaultService } from '../../src/modules/brand-vaults/service.js';
import {
  readBlobText,
  versionKey,
  writeBlobOnce,
} from '../../src/modules/brand-vaults/snapshot-reader.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

// Mailer and Stripe, as the BV22 test found them: Mailer's name from its
// homepage's JSON-LD, its main product's alias from a model's reading of the
// homepage, quoted.
const MAILER: CompanyContext = { name: 'Mailer', domain: 'mailer.test' };
// Another organization's workspace that also researched mailer.test, under
// another name: the same entity key in a different tenant.
const OTHER_MAILER: CompanyContext = {
  name: 'Mailer Inc',
  domain: 'mailer.test',
};
const NOW = new Date('2026-11-03T12:00:00.000Z');
/** The run row id `brand-vault-research` derives from its Inngest run id. */
const RUN_ID = '0641ca56-d797-5ab8-bb0c-6bb1e2625d66';
/** Another run of the same workspace, still running. */
const OTHER_RUN_ID = '7c1a4b9e-3f52-5d08-9e6a-2b84c0d1f3a7';

async function withStore<T>(
  work: (store: BlobStore) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'brand-vault-store-'));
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

function service(runtime: DatabaseRuntime, store: BlobStore, at = NOW) {
  return createResearchService({
    database: runtime.db,
    store,
    findGithubInstallation: () => Promise.resolve(undefined),
    wikidata: { companyItems: () => Promise.resolve(null) },
    addresses: { addressesOf: () => Promise.resolve([]) },
    now: () => at,
  });
}

async function capture(executor: DatabaseExecutor, url: string, hex: string) {
  const [row] = await insertCaptures(executor, [
    { url, finalUrl: url, sha256: hex.repeat(64), fetchedAt: NOW },
  ]);
  if (row === undefined) throw new Error('no capture row');
  const document: RoundDocument = {
    source: 'public',
    url,
    finalUrl: url,
    kind: 'homepage',
    status: 'read',
    sha256: row.sha256,
    captureId: row.id,
  };
  return { row, document };
}

function companyName(
  company: CompanyContext,
  captureId: string,
  url: string,
): Candidate {
  return {
    entity: { kind: 'company', key: company.domain },
    attribute: 'name',
    value: { text: company.name },
    link: null,
    source: { kind: 'capture', captureId, url, origin: 'page', excerpt: null },
  };
}

function alias(
  value: Record<string, unknown>,
  captureId: string,
  url: string,
): Candidate {
  return {
    entity: { kind: 'product', key: 'transactional-email' },
    attribute: 'alias',
    value,
    link: null,
    source: {
      kind: 'capture',
      captureId,
      url,
      origin: 'model',
      excerpt: { text: 'the Mailer API', located: true },
    },
  };
}

function decideInput(
  company: CompanyContext,
  candidates: Candidate[],
  documents: RoundDocument[],
) {
  return {
    company,
    candidates,
    sameAs: [],
    topProduct: null,
    // Each page asked again: its page reader ran, and its alias question
    // was answered.
    checked: documents.flatMap(({ url }) => [
      codeChecked('page', url),
      modelChecked(url, 'product:alias'),
    ]),
    reads: null,
    ownPageUnread: false,
    researchRunId: RUN_ID,
    answered: [],
    listedJobs: [],
    packages: [],
    namedInOwnDocs: [],
    verifiedCompetitorDomains: [],
    homepageUrls: [],
    competitorHomepageNames: [],
  };
}

async function readSnapshot(
  store: BlobStore,
  workspaceId: string,
  versionId: string,
) {
  return brandVaultSnapshotSchema.parse(
    JSON.parse(await readBlobText(store, versionKey(workspaceId, versionId))),
  );
}

describe('Brand Vault decide and publish', () => {
  // Fails if someone drops a scope predicate: listing current facts or
  // entities without the workspace (or organization) filter puts the other
  // workspace's facts about the same company key into this decision and
  // snapshot.
  it("decides and publishes one workspace's facts only", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const other = await insertActiveOrganizationGraph(runtime.db);
        const research = service(runtime, store);
        const mailerHome = await capture(
          runtime.db,
          'https://mailer.test/',
          'a',
        );
        const otherHome = await capture(
          runtime.db,
          'https://mailer.test/about',
          'b',
        );
        const otherScope = {
          orgId: other.organization.id,
          workspaceId: other.workspace.id,
        };
        const mailerScope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };

        await research.decide(
          otherScope,
          decideInput(
            OTHER_MAILER,
            [
              companyName(
                OTHER_MAILER,
                otherHome.row.id,
                otherHome.document.url,
              ),
            ],
            [otherHome.document],
          ),
        );
        await research.decide(
          mailerScope,
          decideInput(
            MAILER,
            [companyName(MAILER, mailerHome.row.id, mailerHome.document.url)],
            [mailerHome.document, otherHome.document],
          ),
        );
        const published = await research.publish(mailerScope, null);

        expect(published.kind).toBe('published');
        if (published.kind !== 'published') return;
        const snapshot = await readSnapshot(
          store,
          mailer.workspace.id,
          published.versionId,
        );
        expect(snapshot.company.key).toBe('mailer.test');
        expect(
          snapshot.company.facts.name?.map(({ value }) => value.text),
        ).toEqual(['Mailer']);
        const otherFacts = await runtime.db
          .selectFrom('brand_facts')
          .select('status')
          .where('org_id', '=', other.organization.id)
          .where('workspace_id', '=', other.workspace.id)
          .execute();
        expect(otherFacts).toEqual([{ status: 'live' }]);
      });
    });
  });

  // Fails if someone inserts the version row before the file is written: a
  // reader would see a version whose snapshot is missing (HLD §15).
  it("writes a version's file before its row exists", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const rowsWhenWritten: number[] = [];
        const watched: BlobStore = {
          ...store,
          profileId: store.profileId,
          read: (locator, options) => store.read(locator, options),
          inspect: (locator, options) => store.inspect(locator, options),
          list: (folder, options) => store.list(folder, options),
          async create(input, options) {
            const versions = await runtime.db
              .selectFrom('brand_vault_versions')
              .select('id')
              .where('org_id', '=', scope.orgId)
              .where('workspace_id', '=', scope.workspaceId)
              .execute();
            rowsWhenWritten.push(versions.length);
            return store.create(input, options);
          },
        };
        const research = service(runtime, watched);
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [companyName(MAILER, home.row.id, home.document.url)],
            [home.document],
          ),
        );

        const published = await research.publish(scope, null);

        expect(published.kind).toBe('published');
        expect(rowsWhenWritten).toEqual([0]);
      });
    });
  });

  // Fails if someone stops publishing version 2, leaves a line's situations
  // out of it, or publishes a new version when only the stored file's
  // version changed: a workspace whose last file is version 1 would get a
  // new version (and its announcement) on a run that found nothing new.
  it('publishes version 2 with situations, and nothing new over a version 1 file of the same facts', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const facts = [
          companyName(MAILER, home.row.id, home.document.url),
          alias(
            { text: 'Mailer API', scope: 'product' },
            home.row.id,
            home.document.url,
          ),
        ];
        const research = service(runtime, store);
        await research.decide(
          scope,
          decideInput(MAILER, facts, [home.document]),
        );
        const first = await research.publish(scope, null);
        if (first.kind !== 'published') throw new Error('Expected a version.');

        // The same facts, as version 1 wrote them: no situations.
        const key = versionKey(mailer.workspace.id, first.versionId);
        const written = JSON.parse(await readBlobText(store, key)) as object;
        const asVersion1 = JSON.stringify(
          { ...written, schemaVersion: 1 },
          (name, value: unknown) => (name === 'situations' ? undefined : value),
        );
        const version1Store: BlobStore = {
          ...store,
          profileId: store.profileId,
          read: (locator, options) =>
            locator.blobKey === blobKey(key)
              ? Promise.resolve(Readable.from([Buffer.from(asVersion1)]))
              : store.read(locator, options),
          inspect: (locator, options) => store.inspect(locator, options),
          list: (folder, options) => store.list(folder, options),
          create: (input, options) => store.create(input, options),
        };
        expect(
          (await service(runtime, version1Store).publish(scope, null)).kind,
        ).toBe('unchanged');

        const product = {
          kind: 'product' as const,
          key: 'transactional-email',
        };
        const situation = {
          kind: 'situation' as const,
          key: 'transactional-email/our-emails-land-in-spam',
        };
        const source = {
          kind: 'capture' as const,
          captureId: home.row.id,
          url: home.document.url,
          origin: 'model' as const,
          excerpt: { text: 'Why are my emails going to spam?', located: true },
        };
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              ...facts,
              {
                entity: situation,
                attribute: 'situation',
                value: {
                  text: 'our emails land in spam',
                  wants: 'emails that reach the inbox',
                },
                link: null,
                source,
              },
              {
                entity: situation,
                attribute: 'belongs_to',
                value: {},
                link: product,
                source,
              },
            ],
            [home.document],
          ),
        );
        const second = await research.publish(scope, null);
        if (second.kind !== 'published') throw new Error('Expected a version.');
        const snapshot = await readSnapshot(
          store,
          mailer.workspace.id,
          second.versionId,
        );
        expect(snapshot.schemaVersion).toBe(2);
        expect(
          snapshot.products.map(({ key: line, situations }) => [
            line,
            situations.map(({ key: id }) => id),
          ]),
        ).toEqual([[product.key, [situation.key]]]);
      });
    });
  });

  // Fails if someone stops moving the company's facts onto its current key,
  // or counts the old key's entity as a second company: a shared-platform
  // workspace held its name under `googleapis.com` (keyed before the private
  // suffixes counted), and the weekly run of 2026-11-23, keyed
  // `fonts.googleapis.com` and finding no company fact, could not
  // publish ("2 company entities").
  it("moves the company's facts onto its current key and publishes one company", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const workspace = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: workspace.organization.id,
          workspaceId: workspace.workspace.id,
        };
        const research = service(runtime, store);
        const home = await capture(
          runtime.db,
          'https://fonts.googleapis.com/',
          'c',
        );
        const before: CompanyContext = {
          name: 'Example Product',
          domain: 'googleapis.com',
        };
        const now: CompanyContext = {
          name: 'Example Product',
          domain: 'fonts.googleapis.com',
        };
        await research.decide(
          scope,
          decideInput(
            before,
            [companyName(before, home.row.id, home.document.url)],
            [home.document],
          ),
        );

        await research.decide(scope, decideInput(now, [], []));
        const published = await research.publish(scope, null);

        if (published.kind !== 'published')
          throw new Error('Expected a version.');
        const snapshot = await readSnapshot(
          store,
          workspace.workspace.id,
          published.versionId,
        );
        expect(snapshot.company.key).toBe('fonts.googleapis.com');
        expect(
          snapshot.company.facts.name?.map(({ value }) => value.text),
        ).toEqual(['Example Product']);
        const facts = await runtime.db
          .selectFrom('brand_facts as fact')
          .innerJoin('brand_entities as entity', 'entity.id', 'fact.entity_id')
          .leftJoin(
            'brand_fact_evidence as evidence',
            'evidence.fact_id',
            'fact.id',
          )
          .select(['entity.key', 'fact.status', 'evidence.capture_id'])
          .where('fact.org_id', '=', scope.orgId)
          .where('fact.workspace_id', '=', scope.workspaceId)
          .orderBy('entity.key')
          .execute();
        expect(facts).toEqual([
          {
            key: 'fonts.googleapis.com',
            status: 'live',
            capture_id: home.row.id,
          },
          { key: 'googleapis.com', status: 'deleted', capture_id: home.row.id },
        ]);
      });
    });
  });

  // Fails if someone writes a second row for an existing value: the same
  // alias found again, its value's keys in another order, from a second
  // capture, is one fact with two sources (database design §2.3).
  it('keeps one row per value and adds the new source to it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const docs = await capture(runtime.db, 'https://mailer.test/docs', 'c');

        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              alias(
                { text: 'Mailer API', scope: 'product' },
                home.row.id,
                home.document.url,
              ),
            ],
            [home.document],
          ),
        );
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              alias(
                { scope: 'product', text: 'Mailer API' },
                docs.row.id,
                docs.document.url,
              ),
            ],
            [home.document, docs.document],
          ),
        );

        const facts = await runtime.db
          .selectFrom('brand_facts')
          .select(['id', 'status'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('attribute', '=', 'alias')
          .execute();
        expect(facts).toHaveLength(1);
        const evidence = await runtime.db
          .selectFrom('brand_fact_evidence')
          .select('capture_id')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('fact_id', '=', facts[0]?.id ?? '')
          .execute();
        expect(evidence.map(({ capture_id }) => capture_id).sort()).toEqual(
          [home.row.id, docs.row.id].sort(),
        );
      });
    });
  });

  // Fails if someone drops the attempt's id from the evidence row, or its
  // scope from the read: an operation only an attempt found could then
  // never be retired by a later attempt of the same job and surface
  // (explore-attempts LLD D8).
  it("retires a value only an attempt reported when a later attempt of its scope doesn't state it", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const attempt = await runtime.db
          .insertInto('brand_attempts')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind: 'job',
            product_key: 'transactional-email',
            capability_key: 'transactional-email/send-an-email',
            surface: 'api',
            model: 'anthropic:claude-opus-5-5',
            started_at: NOW,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const operation: Candidate = {
          entity: {
            kind: 'capability',
            key: 'transactional-email/send-an-email',
          },
          attribute: 'operation',
          value: { op: 'POST /emails' },
          link: null,
          source: { kind: 'attempt', attemptId: attempt.id, excerpt: null },
        };
        const attemptScope = {
          kind: 'job' as const,
          productKey: 'transactional-email',
          capabilityKey: 'transactional-email/send-an-email',
          surface: 'api' as const,
        };

        await research.decide(scope, {
          ...decideInput(MAILER, [operation], []),
          checked: [attemptChecked(attemptScope)],
        });
        const evidence = await runtime.db
          .selectFrom('brand_fact_evidence')
          .select(['origin', 'attempt_id'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        expect(evidence).toEqual([
          { origin: 'attempt', attempt_id: attempt.id },
        ]);

        await research.decide(scope, {
          ...decideInput(MAILER, [], []),
          checked: [attemptChecked(attemptScope)],
        });
        const facts = await runtime.db
          .selectFrom('brand_facts')
          .select('status')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('attribute', '=', 'operation')
          .execute();
        expect(facts).toEqual([{ status: 'deleted' }]);
      });
    });
  });

  // Decided 2026-11-05 (D1 = a), on Mailer's live re-run, where job answers
  // made 282 products with no name ("announcing-the-java-sdk"). Fails if
  // someone lets a job's answer make a product again, or moves a job off a
  // product the vault already names from an earlier run.
  // Fails if someone takes any capture a fact ever cited, or a deleted
  // fact's: a weekly run would then skip a list question whose newest
  // answer was on other bytes, or one whose facts the page no longer states
  // (R9).
  it("finds the bytes each live model fact's newest answer read", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        const research = service(runtime, store);
        const url = 'https://mailer.test/';
        const before = await capture(runtime.db, url, 'a');
        const [row] = await insertCaptures(runtime.db, [
          {
            url,
            finalUrl: url,
            sha256: 'b'.repeat(64),
            fetchedAt: new Date(NOW.getTime() + 3_600_000),
          },
        ]);
        if (row === undefined) throw new Error('no capture row');
        const after = {
          row,
          document: {
            ...before.document,
            sha256: row.sha256,
            captureId: row.id,
          },
        };
        const stated = (read: typeof before) => [
          alias({ text: 'Mailer API', scope: 'product' }, read.row.id, url),
          // A page reader's fact, not a model answer's: never a stage's.
          companyName(MAILER, read.row.id, url),
        ];

        await research.decide(
          scope,
          decideInput(MAILER, stated(before), [before.document]),
        );
        await research.decide(
          scope,
          decideInput(MAILER, stated(after), [after.document]),
        );
        expect(await research.answeredSources(scope, [url])).toEqual([
          {
            url,
            sha256: 'b'.repeat(64),
            entity: { kind: 'product', key: 'transactional-email' },
            attribute: 'alias',
            link: null,
          },
        ]);

        // The page no longer states the alias: its fact is deleted.
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [companyName(MAILER, row.id, url)],
            [after.document],
          ),
        );
        expect(await research.answeredSources(scope, [url])).toEqual([]);
      });
    });
  });

  it('links a job only to a product the vault names', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const blog = await capture(
          runtime.db,
          'https://mailer.test/blog/java-sdk',
          'd',
        );
        const quoted = (captureId: string, url: string, text: string) => ({
          kind: 'capture' as const,
          captureId,
          url,
          origin: 'model' as const,
          excerpt: { text, located: true },
        });
        const job = (key: string, product: string): Candidate[] => [
          {
            entity: { kind: 'capability', key },
            attribute: 'job',
            value: { text: key },
            link: null,
            source: quoted(blog.row.id, blog.document.url, key),
          },
          {
            entity: { kind: 'capability', key },
            attribute: 'belongs_to',
            value: {},
            link: { kind: 'product', key: product },
            source: quoted(blog.row.id, blog.document.url, key),
          },
        ];

        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              {
                entity: { kind: 'product', key: 'broadcasts' },
                attribute: 'name',
                value: { text: 'Broadcasts' },
                link: null,
                source: quoted(home.row.id, home.document.url, 'Broadcasts'),
              },
            ],
            [home.document],
          ),
        );
        await research.decide(scope, {
          ...decideInput(
            MAILER,
            [
              ...job('send-a-broadcast', 'broadcasts'),
              ...job('send-email-from-java', 'announcing-the-java-sdk'),
            ],
            [blog.document],
          ),
          topProduct: { kind: 'product', key: 'broadcasts' },
        });

        const links = await runtime.db
          .selectFrom('brand_facts as fact')
          .innerJoin('brand_entities as entity', 'entity.id', 'fact.entity_id')
          .innerJoin(
            'brand_entities as linked',
            'linked.id',
            'fact.value_entity_id',
          )
          .select(['entity.key as job', 'linked.key as product'])
          .where('fact.org_id', '=', scope.orgId)
          .where('fact.workspace_id', '=', scope.workspaceId)
          .where('fact.attribute', '=', 'belongs_to')
          .orderBy('entity.key')
          .execute();
        expect(links).toEqual([
          { job: 'send-a-broadcast', product: 'broadcasts' },
          { job: 'send-email-from-java', product: 'broadcasts' },
        ]);
        const products = await runtime.db
          .selectFrom('brand_entities')
          .select('key')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('kind', '=', 'product')
          .orderBy('key')
          .execute();
        // The company is never a product (R2): no `mailer` product.
        expect(products.map(({ key }) => key)).toEqual(['broadcasts']);
      });
    });
  });

  // Fails if someone keeps a job's link to a product nothing names: Mailer's
  // live re-run had 282 such products ("announcing-the-java-sdk"). The job
  // goes to the run's top product instead, never to the company (R2).
  it("links a job with no named product to the run's top product", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const quoted = (text: string) => ({
          kind: 'capture' as const,
          captureId: home.row.id,
          url: home.document.url,
          origin: 'model' as const,
          excerpt: { text, located: true },
        });
        const kept = { kind: 'product' as const, key: 'mailer-email-api' };

        await service(runtime, store).decide(scope, {
          ...decideInput(
            MAILER,
            [
              {
                entity: kept,
                attribute: 'name',
                value: { text: 'Mailer Email API' },
                link: null,
                source: quoted('Mailer Email API'),
              },
              {
                entity: { kind: 'capability', key: 'send-email-from-java' },
                attribute: 'belongs_to',
                value: {},
                link: { kind: 'product', key: 'announcing-the-java-sdk' },
                source: quoted('send-email-from-java'),
              },
            ],
            [home.document],
          ),
          topProduct: kept,
        });

        const products = await runtime.db
          .selectFrom('brand_entities')
          .select('key')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('kind', '=', 'product')
          .execute();
        expect(products.map(({ key }) => key)).toEqual(['mailer-email-api']);
      });
    });
  });

  // Fails if someone renames only the candidates: a fresh "Dbcloud Auth"
  // resolved to the stored "Auth" left the run's top product on the fresh
  // key, so a job linked to it kept an unnamed product of its own beside
  // the named one (R4).
  it('links to the stored product a fresh one was resolved to', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const dbcloud = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: dbcloud.organization.id,
          workspaceId: dbcloud.workspace.id,
        };
        const home = await capture(runtime.db, 'https://dbcloud.example/', 'a');
        const quoted = (text: string) => ({
          kind: 'capture' as const,
          captureId: home.row.id,
          url: home.document.url,
          origin: 'model' as const,
          excerpt: { text, located: true },
        });
        const stored = { kind: 'product' as const, key: 'auth' };
        const fresh = { kind: 'product' as const, key: 'dbcloud-auth' };
        const research = service(runtime, store);
        const company = { name: 'Dbcloud', domain: 'dbcloud.example' };
        const named = (entity: typeof stored, text: string) => ({
          entity,
          attribute: 'name' as const,
          value: { text },
          link: null,
          source: quoted(text),
        });
        await research.decide(
          scope,
          decideInput(company, [named(stored, 'Auth')], [home.document]),
        );

        await research.decide(scope, {
          ...decideInput(
            company,
            [
              named(fresh, 'Dbcloud Auth'),
              {
                entity: { kind: 'capability', key: 'sign-in-with-email' },
                attribute: 'belongs_to',
                value: {},
                link: { kind: 'product', key: 'announcing-magic-links' },
                source: quoted('sign-in-with-email'),
              },
            ],
            [home.document],
          ),
          sameAs: [[entityIdentity(fresh), stored]],
          topProduct: fresh,
        });

        const products = await runtime.db
          .selectFrom('brand_entities')
          .select('key')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('kind', '=', 'product')
          .execute();
        expect(products.map(({ key }) => key)).toEqual(['auth']);
      });
    });
  });

  // Fails if someone checks a scoped mark against the fresh owner only: a
  // refreshed job keyed `send-an-email`, resolved to the stored
  // `send-email`, answered its shared page without the old job line, and
  // the old fact stayed live beside the new one.
  it('checks a resolved owner as the stored one it was resolved to', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        const page = await capture(
          runtime.db,
          'https://mailer.test/docs/send-email.md',
          'a',
        );
        const quoted = (text: string) => ({
          kind: 'capture' as const,
          captureId: page.row.id,
          url: page.document.url,
          origin: 'model' as const,
          excerpt: { text, located: true },
        });
        const product = { kind: 'product' as const, key: 'emails' };
        const stored = { kind: 'capability' as const, key: 'send-email' };
        const fresh = { kind: 'capability' as const, key: 'send-an-email' };
        const research = service(runtime, store);
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              {
                entity: product,
                attribute: 'name',
                value: { text: 'Emails' },
                link: null,
                source: quoted('Emails'),
              },
              {
                entity: stored,
                attribute: 'job',
                value: { text: 'Send email' },
                link: null,
                source: quoted('Send email'),
              },
            ],
            [page.document],
          ),
        );

        await research.decide(scope, {
          ...decideInput(MAILER, [], [page.document]),
          sameAs: [[entityIdentity(fresh), stored]],
          checked: [
            modelCheckedFor(page.document.url, 'capability:job', fresh),
          ],
        });

        const job = await runtime.db
          .selectFrom('brand_facts')
          .select('status')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('attribute', '=', 'job')
          .executeTakeFirstOrThrow();
        expect(job.status).toBe('deleted');
      });
    });
  });

  // Fails if someone publishes a first version without moving onboarding to
  // generating: generation's end of that step would find the row elsewhere
  // (LLD §12).
  it('moves onboarding from researching to generating with the first version', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        await runtime.db
          .insertInto('onboarding')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            step: 'researching',
            started_by: mailer.user.id,
            step_changed_by: mailer.user.id,
          })
          .execute();
        const research = service(runtime, store);
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [companyName(MAILER, home.row.id, home.document.url)],
            [home.document],
          ),
        );

        const published = await research.publish(scope, null);

        expect(published.kind).toBe('published');
        const onboarding = await runtime.db
          .selectFrom('onboarding')
          .select('step')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .executeTakeFirstOrThrow();
        expect(onboarding.step).toBe('generating');
      });
    });
  });

  // Fails if someone leaves a run without ended_at or sources after a
  // failure: the database refuses a failure cause on a running run, and the
  // page would show research running for ever. Its waiting capture request
  // ends with it, so the worker never claims it (LLD §8 onFailure).
  it('ends a failed run with its cause, its sources and its waiting requests', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const begun = await research.begin(
          scope,
          { trigger: 'first_fill' },
          RUN_ID,
          'owner-run',
        );
        if (begun.kind !== 'started') throw new Error('no run in progress');
        await insertCaptureRequest(runtime.db, {
          ...scope,
          researchRunId: RUN_ID,
          urls: [{ url: 'https://mailer.test/', kind: 'homepage' }],
          now: NOW,
        });

        await research.failRun(
          { ...scope, runId: RUN_ID },
          'Research stopped.',
        );

        const run = await runtime.db
          .selectFrom('brand_research_runs')
          .select(['ended_at', 'sources', 'failure_cause'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', '=', RUN_ID)
          .executeTakeFirstOrThrow();
        expect(run).toEqual({
          ended_at: NOW,
          sources: [],
          failure_cause: 'Research stopped.',
        });
        const requests = await runtime.db
          .selectFrom('brand_capture_requests')
          .select(['state', 'failure_cause'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        expect(requests).toEqual([
          { state: 'ended', failure_cause: 'Research stopped.' },
        ]);
      });
    });
  });

  // Fails if someone lets onFailure end a different run's row: failing one
  // run by its id must leave another running run of the same workspace, and
  // its capture request, running.
  it("ends only the failed run's row and requests", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        for (const runId of [RUN_ID, OTHER_RUN_ID]) {
          // Sequential: each request belongs to the run inserted before it.
          await insertResearchRun(runtime.db, {
            ...scope,
            runId,
            trigger: 'weekly',
            inngestRunId: 'owner-run',
            now: NOW,
          });
          await insertCaptureRequest(runtime.db, {
            ...scope,
            researchRunId: runId,
            urls: [{ url: 'https://mailer.test/', kind: 'homepage' }],
            now: NOW,
          });
        }

        await research.failRun(
          { ...scope, runId: RUN_ID },
          'Research stopped.',
        );

        const runs = await runtime.db
          .selectFrom('brand_research_runs')
          .select(['id', 'ended_at', 'failure_cause'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .orderBy('id')
          .execute();
        expect(runs).toEqual([
          { id: RUN_ID, ended_at: NOW, failure_cause: 'Research stopped.' },
          { id: OTHER_RUN_ID, ended_at: null, failure_cause: null },
        ]);
        const requests = await runtime.db
          .selectFrom('brand_capture_requests')
          .select(['research_run_id', 'state'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .orderBy('research_run_id')
          .execute();
        expect(requests).toEqual([
          { research_run_id: RUN_ID, state: 'ended' },
          { research_run_id: OTHER_RUN_ID, state: 'waiting' },
        ]);
      });
    });
  });

  // Fails if someone drops the organization's status from the read research
  // starts from: a run-feedback or release event sent for a disabled
  // organization would ask the research providers and the model.
  it.each([
    { organization: 'an active organization', change: null, ends: false },
    { organization: 'a disabled organization', change: 'disable', ends: true },
  ] as const)('begins research for $organization', async ({ change, ends }) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        if (change === 'disable')
          await runtime.db
            .updateTable('organizations')
            .set({ status: 'disabled' })
            .where('id', '=', scope.orgId)
            .execute();

        const beginning = service(runtime, store).begin(
          scope,
          { trigger: 'person' },
          RUN_ID,
          'owner-run',
        );

        if (ends)
          await expect(beginning).rejects.toBeInstanceOf(
            BrandVaultWorkspaceMissingError,
          );
        else
          await expect(beginning).resolves.toMatchObject({
            kind: 'started',
          });
      });
    });
  });

  // Fails if someone lets a run wait for ever on a capture request the
  // claim will never hand out: a deleted workspace's, or a disabled
  // organization's, request stays waiting, so reading it fails the run
  // (whose failure ends the request); an active workspace's keeps waiting.
  it.each([
    { workspace: 'an active workspace', change: null, ends: false },
    { workspace: 'a deleted workspace', change: 'delete', ends: true },
    { workspace: 'a disabled organization', change: 'disable', ends: true },
  ] as const)(
    'reads a waiting capture request of $workspace',
    async ({ change, ends }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        await withStore(async (store) => {
          const mailer = await insertActiveOrganizationGraph(runtime.db);
          const scope = {
            orgId: mailer.organization.id,
            workspaceId: mailer.workspace.id,
          };
          await insertResearchRun(runtime.db, {
            ...scope,
            runId: RUN_ID,
            trigger: 'weekly',
            inngestRunId: 'owner-run',
            now: NOW,
          });
          const asked = [{ url: 'https://mailer.test/', kind: 'homepage' }];
          const request = await insertCaptureRequest(runtime.db, {
            ...scope,
            researchRunId: RUN_ID,
            urls: asked,
            now: NOW,
          });
          if (change === 'delete')
            await runtime.db
              .updateTable('workspaces')
              .set({ deleted_at: NOW, deleted_by: mailer.user.id })
              .where('id', '=', scope.workspaceId)
              .execute();
          if (change === 'disable')
            await runtime.db
              .updateTable('organizations')
              .set({ status: 'disabled' })
              .where('id', '=', scope.orgId)
              .execute();

          const reading = service(runtime, store).readCaptureRound(
            { ...scope, requestId: request.id },
            asked,
          );

          if (ends)
            await expect(reading).rejects.toBeInstanceOf(
              BrandVaultWorkspaceMissingError,
            );
          else await expect(reading).resolves.toEqual({ kind: 'waiting' });
        });
      });
    },
  );

  // Fails if someone reads a capture round that ended for our reason as
  // pages that could not be read: research would publish parcelbox-com.test with
  // no competitors while its collector image was missing (2026-11-09).
  it('reads a capture round that ended for our reason as failed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const parcelbox = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: parcelbox.organization.id,
          workspaceId: parcelbox.workspace.id,
        };
        await insertResearchRun(runtime.db, {
          ...scope,
          runId: RUN_ID,
          trigger: 'first_fill',
          inngestRunId: 'owner-run',
          now: NOW,
        });
        const asked = [{ url: 'https://inpost.test/', kind: 'homepage' }];
        const request = await insertCaptureRequest(runtime.db, {
          ...scope,
          researchRunId: RUN_ID,
          urls: asked,
          now: NOW,
        });
        const cause =
          'The scan could not start because of a problem on our side. Try scanning again.';
        await runtime.db
          .updateTable('brand_capture_requests')
          .set({
            state: 'ended',
            failure_cause: cause,
            ended_at: NOW,
          })
          .where('id', '=', request.id)
          .execute();

        await expect(
          service(runtime, store).readCaptureRound(
            { ...scope, requestId: request.id },
            asked,
          ),
        ).resolves.toEqual({ kind: 'failed', cause });
      });
    });
  });

  // Fails if someone lets a change run reuse a capture: the daily check's
  // run at 05:00 would reuse the previous 05:00 check's capture of the same
  // llms.txt, just under a day old, and never see it change (LLD §7). A
  // weekly run still reuses it (BV16).
  it.each([
    { trigger: 'change', reused: 0 },
    { trigger: 'weekly', reused: 1 },
  ] as const)(
    "reuses $reused of the last day's captures on a $trigger run",
    async ({ trigger, reused }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        await withStore(async (store) => {
          const mailer = await insertActiveOrganizationGraph(runtime.db);
          const scope = {
            orgId: mailer.organization.id,
            workspaceId: mailer.workspace.id,
          };
          await insertResearchRun(runtime.db, {
            ...scope,
            runId: RUN_ID,
            trigger,
            inngestRunId: 'owner-run',
            now: NOW,
          });
          const url = 'https://mailer.test/llms.txt';
          await insertCaptures(runtime.db, [
            {
              url,
              finalUrl: url,
              sha256: 'b'.repeat(64),
              fetchedAt: new Date(NOW.getTime() - 23.5 * 60 * 60 * 1000),
            },
          ]);

          const requested = await service(runtime, store).requestCaptures(
            { ...scope, runId: RUN_ID },
            [{ url, kind: 'change_file' }],
            trigger,
          );

          expect(requested.reused).toHaveLength(reused);
          expect(requested.kind).toBe(
            reused === 0 ? 'requested' : 'reused_all',
          );
        });
      });
    },
  );

  // Agentrail's run of 2026-11-23 never asked for its openapi.json: the
  // weekly run before had reused that file's capture from the same day, so
  // no capture request held it and "what the newest full run read" lost it,
  // and the run retired the 30 API facts read from it. A failed run read
  // less than research reads, so the run before it is the one read again.
  // Fails if someone records only what a run requested, or seeds a weekly
  // run from a failed one.
  it.each([
    { between: 'nothing', failedBetween: false },
    { between: 'a failed run', failedBetween: true },
  ])(
    'asks a weekly run again for a document the last full run reused, with $between between',
    async ({ failedBetween }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        await withStore(async (store) => {
          const mailer = await insertActiveOrganizationGraph(runtime.db);
          const scope = {
            orgId: mailer.organization.id,
            workspaceId: mailer.workspace.id,
          };
          const hour = 60 * 60 * 1000;
          const at = (hours: number) => new Date(NOW.getTime() + hours * hour);
          const openapi = 'https://mailer.test/openapi.json';
          await insertCaptures(runtime.db, [
            {
              url: openapi,
              finalUrl: openapi,
              sha256: 'd'.repeat(64),
              fetchedAt: at(-1),
            },
          ]);
          const first = service(runtime, store);
          const begun = await first.begin(
            scope,
            { trigger: 'weekly' },
            RUN_ID,
            'owner-run',
          );
          if (begun.kind !== 'started') throw new Error('the run is waiting');
          const requested = await first.requestCaptures(
            { ...scope, runId: RUN_ID },
            [{ url: openapi, kind: 'page' }],
            'weekly',
          );
          expect(requested.kind).toBe('reused_all');
          await first.endRun({ ...scope, runId: RUN_ID }, []);
          if (failedBetween) {
            const failing = service(runtime, store, at(1));
            await failing.begin(
              scope,
              { trigger: 'weekly' },
              OTHER_RUN_ID,
              'owner-run',
            );
            await failing.failRun(
              { ...scope, runId: OTHER_RUN_ID },
              RESEARCH_STOPPED_CAUSE,
            );
          }

          const next = await service(runtime, store, at(2)).begin(
            scope,
            { trigger: 'weekly' },
            '0641ca56-d797-5ab8-bb0c-6bb1e2625d68',
            'owner-run',
          );

          if (next.kind !== 'started') throw new Error('the run is waiting');
          expect(next.start.newestFullRunReadUrls).toContainEqual({
            url: openapi,
            kind: 'page',
          });
        });
      });
    },
  );

  // Greptile on #427: postbox.test's homepage ends on
  // www.parentco.test/en-us/postbox.md, the page that becomes PostBox's
  // website. Fails if someone reuses a capture as ending on the URL asked for
  // again: the competitor then loses that website whenever another run read
  // the homepage in the last day.
  it('keeps where a reused capture ended', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        await insertResearchRun(runtime.db, {
          ...scope,
          runId: RUN_ID,
          trigger: 'first_fill',
          inngestRunId: 'owner-run',
          now: NOW,
        });
        await insertCaptures(runtime.db, [
          {
            url: 'https://postbox.test/',
            finalUrl: 'https://www.parentco.test/en-us/postbox.md',
            sha256: 'c'.repeat(64),
            fetchedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
          },
        ]);

        const requested = await service(runtime, store).requestCaptures(
          { ...scope, runId: RUN_ID },
          [{ url: 'https://postbox.test/', kind: 'competitor_homepage' }],
          'first_fill',
        );

        expect(requested.reused).toMatchObject([
          {
            url: 'https://postbox.test/',
            finalUrl: 'https://www.parentco.test/en-us/postbox.md',
          },
        ]);
      });
    });
  });

  // Fails if someone stops recording the pages an answered question read, or
  // reads an older answer than the newest: a refresh would ask Mailer's
  // profile again every week though its pages hadn't changed, or skip it on
  // pages a newer answer no longer read.
  it('records the pages each answered question read, and reads back the newest', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const later = '0641ca56-d797-5ab8-bb0c-6bb1e2625d67';
        for (const runId of [RUN_ID, later])
          await insertResearchRun(runtime.db, {
            ...scope,
            runId,
            trigger: 'weekly',
            inngestRunId: 'owner-run',
            now: NOW,
          });
        const home = { url: 'https://mailer.test/', sha256: 'a'.repeat(64) };
        const pricing = {
          url: 'https://mailer.test/pricing',
          sha256: 'b'.repeat(64),
        };

        await research.decide(scope, {
          ...decideInput(MAILER, [], []),
          researchRunId: RUN_ID,
          answered: [{ question: 'profile', pages: [home, pricing] }],
        });
        // Fails too if someone writes a question's page twice (two products
        // listing one job whose steps share a page abort the decide on the
        // unique index), or stores a resolved product under its fresh key
        // (the next refresh asks by the stored key) (Greptile, #577).
        await research.decide(scope, {
          ...decideInput(MAILER, [], []),
          sameAs: [
            [
              entityIdentity({ kind: 'product', key: 'mailer-emails' }),
              { kind: 'product', key: 'emails' },
            ],
          ],
          researchRunId: later,
          answered: [
            { question: 'profile', pages: [home] },
            { question: 'job lister mailer-emails', pages: [pricing] },
            { question: 'steps send-an-email', pages: [home] },
            { question: 'steps send-an-email', pages: [home] },
          ],
        });

        const newest = await research.answeredQuestions(scope, [
          'profile',
          'job lister emails',
          'job lister broadcasts',
          'steps send-an-email',
        ]);
        expect(Object.fromEntries(newest)).toEqual({
          profile: [home],
          'job lister emails': [pricing],
          'steps send-an-email': [home],
        });
      });
    });
  });

  // Fails if someone stops recording the pages a job lister cited for each
  // job, drops a job it cited none for, reads an older listing than the
  // newest, or stores a resolved job under its fresh key: a refresh whose
  // line's pages are unchanged would list Mailer's jobs again on every run
  // (Agentrail, 2026-11-22), or stand on a job whose steps were dropped.
  it('records the pages a job lister cited for each job, and reads back the newest', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const later = '0641ca56-d797-5ab8-bb0c-6bb1e2625d67';
        for (const runId of [RUN_ID, later])
          await insertResearchRun(runtime.db, {
            ...scope,
            runId,
            trigger: 'weekly',
            inngestRunId: 'owner-run',
            now: NOW,
          });
        const sendDocs = 'https://mailer.test/docs/send-with-nodejs';

        await research.decide(scope, {
          ...decideInput(MAILER, [], []),
          researchRunId: RUN_ID,
          listedJobs: [
            { jobKey: 'emails/send-an-email', pages: [sendDocs] },
            { jobKey: 'emails/verify-a-domain', pages: [] },
          ],
        });
        await research.decide(scope, {
          ...decideInput(MAILER, [], []),
          sameAs: [
            [
              entityIdentity({
                kind: 'capability',
                key: 'emails/send-an-email-with-node',
              }),
              { kind: 'capability', key: 'emails/send-an-email' },
            ],
          ],
          researchRunId: later,
          listedJobs: [{ jobKey: 'emails/send-an-email-with-node', pages: [] }],
        });

        const listed = await research.listedJobPages(scope, [
          'emails/send-an-email',
          'emails/verify-a-domain',
          'emails/schedule-an-email',
        ]);
        expect(Object.fromEntries(listed)).toEqual({
          'emails/send-an-email': [],
          'emails/verify-a-domain': [],
        });
      });
    });
  });

  // Fails if someone drops the ended-run guard from decide, publish or a
  // capture request: a research function that went on after the gone-runs
  // sweep failed its run would write facts, publish a version or ask for
  // captures under a run that has ended, beside the workspace's next run.
  it('refuses decide, publish and capture requests for a run that has ended', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const earlier = '0641ca56-d797-5ab8-bb0c-6bb1e2625d67';
        for (const runId of [earlier, RUN_ID])
          await insertResearchRun(runtime.db, {
            ...scope,
            runId,
            trigger: 'weekly',
            inngestRunId: 'owner-run',
            now: NOW,
          });
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const pricing = await capture(
          runtime.db,
          'https://mailer.test/pricing',
          'b',
        );
        // An earlier run's facts, so a version could be built.
        await research.decide(scope, {
          ...decideInput(
            MAILER,
            [companyName(MAILER, home.row.id, home.document.url)],
            [home.document],
          ),
          researchRunId: earlier,
        });
        await research.endRun({ ...scope, runId: earlier }, []);
        await research.failRun(
          { ...scope, runId: RUN_ID },
          RESEARCH_STOPPED_CAUSE,
        );
        const factsBefore = await runtime.db
          .selectFrom('brand_facts')
          .select('id')
          .where('workspace_id', '=', scope.workspaceId)
          .execute();

        await expect(
          research.decide(scope, {
            ...decideInput(
              MAILER,
              [companyName(MAILER, pricing.row.id, pricing.document.url)],
              [pricing.document],
            ),
            researchRunId: RUN_ID,
          }),
        ).rejects.toBeInstanceOf(BrandVaultRunEndedError);
        await expect(research.publish(scope, RUN_ID)).rejects.toBeInstanceOf(
          BrandVaultRunEndedError,
        );
        await expect(
          research.requestCaptures(
            { ...scope, runId: RUN_ID },
            [{ url: 'https://mailer.test/docs', kind: 'page' }],
            'weekly',
          ),
        ).rejects.toBeInstanceOf(BrandVaultRunEndedError);
        // Every URL reusable (the homepage was captured at NOW): no request
        // to insert, and still nothing recorded on the ended run. Fails if
        // someone answers an all-reused round, and records its reuse, outside
        // the transaction that locks the run and checks it has not ended.
        await expect(
          research.requestCaptures(
            { ...scope, runId: RUN_ID },
            [{ url: home.document.url, kind: 'homepage' }],
            'weekly',
          ),
        ).rejects.toBeInstanceOf(BrandVaultRunEndedError);

        const { reused_urls: reused } = await runtime.db
          .selectFrom('brand_research_runs')
          .select('reused_urls')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', '=', RUN_ID)
          .executeTakeFirstOrThrow();
        expect(reused).toEqual([]);
        const written = await runtime.db
          .selectFrom('brand_facts')
          .select('id')
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        const versions = await runtime.db
          .selectFrom('brand_vault_versions')
          .select('id')
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        const requests = await runtime.db
          .selectFrom('brand_capture_requests')
          .select('id')
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        expect({ written, versions, requests }).toEqual({
          written: factsBefore,
          versions: [],
          requests: [],
        });
      });
    });
  });

  // Greptile on #427: decide's status moves are one statement per kind of
  // change. Fails if someone loses a moved fact from the batch, or its
  // audit event: Mailer's "Mailer API" alias, live from its homepage, is
  // deleted once a second run reads the homepage again and no longer finds
  // it there.
  it('deletes a fact its re-read page no longer states, with its audit event', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const mailerApi = { text: 'Mailer API', scope: 'product' };

        await research.decide(
          scope,
          decideInput(
            MAILER,
            [alias(mailerApi, home.row.id, home.document.url)],
            [home.document],
          ),
        );
        await research.decide(scope, decideInput(MAILER, [], [home.document]));

        const fact = await runtime.db
          .selectFrom('brand_facts')
          .select(['id', 'status', 'status_changed_by'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('attribute', '=', 'alias')
          .executeTakeFirstOrThrow();
        expect(fact).toMatchObject({
          status: 'deleted',
          status_changed_by: null,
        });
        const audits = await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'metadata'])
          .where('org_id', '=', scope.orgId)
          .where('resource_id', '=', fact.id)
          .execute();
        expect(audits).toEqual([
          {
            action: 'brand_fact.status_changed',
            metadata: { workspaceId: scope.workspaceId, status: 'deleted' },
          },
        ]);
      });
    });
  });

  // Entity rows are never deleted. Fails if someone lists every entity the
  // workspace ever had on the page again: Buildrunner's showed bare "Claim",
  // "SDK" and "Product" headings for entities whose facts were all deleted
  // or whose only live fact was their link to an owner.
  it('lists on the page only an entity a live fact other than its link describes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db, {
          role: 'member',
        });
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const claimLink: Candidate = {
          entity: { kind: 'claim', key: 'send-emails-in-minutes' },
          attribute: 'belongs_to',
          value: {},
          link: { kind: 'company', key: MAILER.domain },
          source: {
            kind: 'capture',
            captureId: home.row.id,
            url: home.document.url,
            origin: 'model',
            excerpt: { text: 'Send emails in minutes', located: true },
          },
        };
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              alias(
                { text: 'Mailer API', scope: 'product' },
                home.row.id,
                home.document.url,
              ),
              claimLink,
            ],
            [home.document],
          ),
        );
        if (mailer.organization.external_auth_id === null)
          throw new Error('Expected an external organization.');
        const member = await accessContextService.requireOrganization(
          runtime.db,
          {
            mode: 'direct_user',
            caller: {
              type: 'user',
              externalAuthUserId: mailer.user.external_auth_id,
            },
            authority: { externalAuthUserId: mailer.user.external_auth_id },
            externalAuthOrgId: mailer.organization.external_auth_id,
            externalAuthSessionId: 'brand-vault-page',
            tokenId: 'brand-vault-page',
            issuedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          },
        );
        const vault = createBrandVaultService({
          database: runtime.db,
          snapshots: undefined,
          research: {
            publish: () =>
              Promise.reject(new Error('A read must not request research.')),
          },
          reportFailure: (error) => {
            throw error;
          },
        });
        const kinds = async () =>
          (await vault.get(member, scope.workspaceId)).entities.map(
            ({ kind }) => kind,
          );
        // The company has no fact, and the claim only its link.
        expect(await kinds()).toEqual(['product']);
        // The homepage no longer states the alias: the product has no live
        // fact left.
        await research.decide(scope, decideInput(MAILER, [], [home.document]));
        expect(await kinds()).toEqual([]);

        // A line's situation and a job serving it (understanding LLD Q6):
        // the job reaches the page, the situation and the serves fact do not.
        const quoted = {
          kind: 'capture' as const,
          captureId: home.row.id,
          url: home.document.url,
          origin: 'model' as const,
          excerpt: { text: 'Send emails in minutes', located: true },
        };
        const line = { kind: 'product' as const, key: 'transactional-email' };
        const situation = {
          kind: 'situation' as const,
          key: 'transactional-email/our-emails-land-in-spam',
        };
        const job = {
          kind: 'capability' as const,
          key: 'transactional-email/send-an-email',
        };
        await research.decide(
          scope,
          decideInput(
            MAILER,
            [
              {
                entity: situation,
                attribute: 'situation',
                value: {
                  text: 'our emails land in spam',
                  wants: 'emails that reach the inbox',
                },
                link: null,
                source: quoted,
              },
              {
                entity: situation,
                attribute: 'belongs_to',
                value: {},
                link: line,
                source: quoted,
              },
              {
                entity: job,
                attribute: 'job',
                value: { text: 'send an email' },
                link: null,
                source: quoted,
              },
              {
                entity: job,
                attribute: 'belongs_to',
                value: {},
                link: line,
                source: quoted,
              },
              {
                entity: job,
                attribute: 'serves',
                value: {},
                link: situation,
                source: quoted,
              },
            ],
            [home.document],
          ),
        );
        const page = await vault.get(member, scope.workspaceId);
        expect(page.entities.map(({ kind }) => kind)).toContain('capability');
        expect(page.entities.map(({ kind }) => kind)).not.toContain(
          'situation',
        );
        expect(
          page.entities.flatMap(({ facts }) =>
            facts.map(({ attribute }) => attribute),
          ),
        ).not.toContain('serves');
      });
    });
  });

  // Buildrunner at checkpoint 3 (2026-11-21): its homepage tagline named
  // "GitHub" (github.com) and outside research gave "GitHub-hosted runners"
  // on a docs.github.com page. Fails if someone reads the page's competitors
  // from raw facts again: the Admin and brand_get_vault would see GitHub
  // twice while every version shows it once.
  it('shows one competitor per site on the page and in the version', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const buildrunner = await insertActiveOrganizationGraph(runtime.db, {
          role: 'member',
        });
        const scope = {
          orgId: buildrunner.organization.id,
          workspaceId: buildrunner.workspace.id,
        };
        const company: CompanyContext = {
          name: 'Buildrunner',
          domain: 'buildrunner.test',
        };
        const research = service(runtime, store);
        const home = await capture(
          runtime.db,
          'https://www.buildrunner.test/',
          'c',
        );
        const hostedPage = await capture(
          runtime.db,
          'https://docs.github.com/en/actions/how-tos/manage-runners/github-hosted-runners/use-github-hosted-runners',
          'd',
        );
        const github = { kind: 'competitor' as const, key: 'github.com' };
        const hosted = {
          kind: 'competitor' as const,
          key: 'docs.github.com/en/actions/how-tos/manage-runners/github-hosted-runners/use-github-hosted-runners',
        };
        const tagline =
          'A dead simple, drop-in replacement that costs 60% less than GitHub runners';
        const why =
          "Buyers compare GitHub-hosted runners' published per-minute prices with Buildrunner's lower listed prices at equivalent vCPU counts.";
        const fromHome = {
          kind: 'capture' as const,
          captureId: home.row.id,
          url: home.document.url,
          origin: 'model' as const,
          excerpt: { text: tagline, located: true },
        };
        const fromResearch = {
          kind: 'research' as const,
          captureId: hostedPage.row.id,
          url: hostedPage.document.url,
          provider: 'parallel' as const,
          confidence: null,
          excerpt: { text: why, located: true },
        };
        await research.decide(scope, {
          ...decideInput(
            company,
            [
              {
                entity: { kind: 'company', key: 'buildrunner.test' },
                attribute: 'name',
                value: { text: 'Buildrunner' },
                link: null,
                source: fromHome,
              },
              {
                entity: github,
                attribute: 'name',
                value: { text: 'GitHub' },
                link: null,
                source: fromHome,
              },
              {
                entity: github,
                attribute: 'competes_with',
                value: { why: tagline },
                link: { kind: 'company', key: 'buildrunner.test' },
                source: fromHome,
              },
              {
                entity: { kind: 'website', key: 'github.com' },
                attribute: 'belongs_to',
                value: {},
                link: github,
                source: fromHome,
              },
              {
                entity: { kind: 'website', key: 'github.com' },
                attribute: 'host',
                value: { host: 'github.com', path: '' },
                link: null,
                source: fromHome,
              },
              {
                entity: hosted,
                attribute: 'name',
                value: { text: 'GitHub-hosted runners' },
                link: null,
                source: fromResearch,
              },
              {
                entity: hosted,
                attribute: 'competes_with',
                value: { why },
                link: { kind: 'company', key: 'buildrunner.test' },
                source: fromResearch,
              },
            ],
            [home.document],
          ),
          verifiedCompetitorDomains: [github.key, hosted.key],
        });
        if (buildrunner.organization.external_auth_id === null)
          throw new Error('Expected an external organization.');
        const member = await accessContextService.requireOrganization(
          runtime.db,
          {
            mode: 'direct_user',
            caller: {
              type: 'user',
              externalAuthUserId: buildrunner.user.external_auth_id,
            },
            authority: {
              externalAuthUserId: buildrunner.user.external_auth_id,
            },
            externalAuthOrgId: buildrunner.organization.external_auth_id,
            externalAuthSessionId: 'brand-vault-page',
            tokenId: 'brand-vault-page',
            issuedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          },
        );
        const vault = createBrandVaultService({
          database: runtime.db,
          snapshots: undefined,
          research: {
            publish: () =>
              Promise.reject(new Error('A read must not request research.')),
          },
          reportFailure: (error) => {
            throw error;
          },
        });
        const page = await vault.get(member, scope.workspaceId);
        expect(
          page.entities
            .filter(({ kind }) => kind === 'competitor')
            .map(({ domain }) => domain),
        ).toEqual([hosted.key]);
        // Fails if someone keeps a hidden competitor's website on the page,
        // where the page would list it under the company.
        expect(page.entities.map(({ kind }) => kind)).not.toContain('website');
        const published = await research.publish(scope, null);
        if (published.kind !== 'published')
          throw new Error('Expected a version.');
        const snapshot = await readSnapshot(
          store,
          scope.workspaceId,
          published.versionId,
        );
        expect(snapshot.competitors.map(({ key }) => key)).toEqual([
          hosted.key,
        ]);
      });
    });
  });

  // Buildrunner's vault kept a stranger's npm `buildrunner`, with its
  // language, version and link to the company, because a prose line once
  // linked it back. Fails if someone stops checking stored facts on a full
  // run, or lets a rejected package's other facts stand.
  it('takes a package a full run rejects down with every research fact of it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const buildrunner = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: buildrunner.organization.id,
          workspaceId: buildrunner.workspace.id,
        };
        const company: CompanyContext = {
          name: 'Buildrunner',
          domain: 'buildrunner.test',
        };
        const research = service(runtime, store);
        const url = 'https://registry.npmjs.org/buildrunner';
        const npm = await capture(runtime.db, url, 'b');
        const entity = { kind: 'sdk', key: 'npm:buildrunner' } as const;
        const source = {
          kind: 'capture',
          captureId: npm.row.id,
          url,
          origin: 'registry',
          excerpt: null,
        } as const;
        const found: Candidate[] = [
          {
            entity,
            attribute: 'registry_package',
            value: { registry: 'npm', package: 'buildrunner', role: 'library' },
            link: null,
            source,
          },
          {
            entity,
            attribute: 'language',
            value: { language: 'JavaScript' },
            link: null,
            source,
          },
        ];
        const base = {
          ...decideInput(company, found, []),
          checked: [],
        };
        // The old reading: a sentence on its own pages named `buildrunner`.
        await research.decide(scope, {
          ...base,
          namedInOwnDocs: ['buildrunner'],
        });
        const live = () =>
          runtime.db
            .selectFrom('brand_facts')
            .select('attribute')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .where('status', '=', 'live')
            .orderBy('attribute')
            .execute();
        expect((await live()).map(({ attribute }) => attribute)).toEqual([
          'belongs_to',
          'language',
          'registry_package',
        ]);
        // A weekly run reads the registry again; nothing links it back now.
        await research.decide(scope, {
          ...base,
          candidates: [],
          reads: [readsDocument(url)],
          packages: [
            {
              key: 'npm:buildrunner',
              status: 'found',
              repository: 'git+https://github.com/someone-else/buildrunner.git',
              registryName: null,
            },
          ],
        });
        expect(await live()).toEqual([]);
      });
    });
  });

  // An Admin edits and deletes in place (decided 2026-11-07). Fails if
  // someone lets research bring back a value a person deleted, shows a
  // deleted fact on the page, keeps the old value live after an edit, or
  // stops giving the page a competitor's domain to link.
  it("keeps an Admin's deletion and edit when research finds the old values again", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const research = service(runtime, store);
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const mailerApi = { text: 'Mailer API', scope: 'product' };
        const emailApi = { text: 'Email API', scope: 'product' };
        const found = [
          alias(mailerApi, home.row.id, home.document.url),
          alias(emailApi, home.row.id, home.document.url),
        ];
        // A competitor research verified on its own homepage.
        const postbox: Candidate = {
          entity: { kind: 'competitor', key: 'postbox.test' },
          attribute: 'name',
          value: { text: 'PostBox' },
          link: null,
          source: {
            kind: 'capture',
            captureId: home.row.id,
            url: home.document.url,
            origin: 'model',
            excerpt: { text: 'PostBox', located: true },
          },
        };
        await research.decide(scope, {
          ...decideInput(MAILER, [...found, postbox], [home.document]),
          verifiedCompetitorDomains: ['postbox.test'],
        });
        if (mailer.organization.external_auth_id === null)
          throw new Error('Expected an external organization.');
        const admin = accessContextService.requireAdmin(
          await accessContextService.requireOrganization(runtime.db, {
            mode: 'direct_user',
            caller: {
              type: 'user',
              externalAuthUserId: mailer.user.external_auth_id,
            },
            authority: { externalAuthUserId: mailer.user.external_auth_id },
            externalAuthOrgId: mailer.organization.external_auth_id,
            externalAuthSessionId: 'brand-vault-facts',
            tokenId: 'brand-vault-facts',
            issuedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          }),
        );
        const requested: unknown[] = [];
        const vault = createBrandVaultService({
          database: runtime.db,
          snapshots: undefined,
          research: {
            publish: (event) => {
              requested.push(event);
              return Promise.resolve();
            },
          },
          reportFailure: (error) => {
            throw error;
          },
        });
        const factOf = async (text: string) => {
          const page = await vault.get(admin, scope.workspaceId);
          return page.entities
            .flatMap((entity) => entity.facts)
            .find((fact) => fact.value.text === text);
        };
        const mailerApiFact = await factOf('Mailer API');
        const emailApiFact = await factOf('Email API');
        if (!mailerApiFact || !emailApiFact) throw new Error('not decided');

        await expect(
          vault.deleteFact(admin, {
            workspaceId: scope.workspaceId,
            factId: mailerApiFact.id,
          }),
        ).resolves.toBeUndefined();
        const edited = await vault.editFact(
          admin,
          { workspaceId: scope.workspaceId, factId: emailApiFact.id },
          { value: { text: 'Mailer Email API', scope: 'product' } },
        );
        // The same value again is refused: one live row per value.
        await expect(
          vault.editFact(
            admin,
            { workspaceId: scope.workspaceId, factId: edited.id },
            { value: { text: 'Mailer Email API', scope: 'product' } },
          ),
        ).rejects.toBeInstanceOf(ConflictError);
        // Research reads the homepage again and finds both old values.
        await research.decide(
          scope,
          decideInput(MAILER, found, [home.document]),
        );

        const page = await vault.get(admin, scope.workspaceId);
        expect(
          page.entities
            .flatMap((entity) => entity.facts)
            .filter((fact) => fact.attribute === 'alias')
            .map((fact) => fact.value.text),
        ).toEqual(['Mailer Email API']);
        expect(requested).toHaveLength(2);
        // The page links a competitor's own domain; no other key leaves.
        expect(
          page.entities.map(({ kind, domain }) => ({ kind, domain })),
        ).toEqual(
          expect.arrayContaining([
            { kind: 'competitor', domain: 'postbox.test' },
            { kind: 'product', domain: null },
          ]),
        );
        expect(
          page.entities.filter(
            ({ kind, domain }) => kind !== 'competitor' && domain !== null,
          ),
        ).toEqual([]);
      });
    });
  });

  // Fails if someone drops the `id <> runId` filter (a run would wait on its
  // own row for ever) or the `ended_at is null` filter (an ended run would
  // hold every later run and person edit): one run per workspace (HLD §5).
  // Fails if someone writes a decision's facts or evidence in one statement:
  // PostgreSQL takes at most 65,535 bind parameters, and a first fill of
  // Mailer wrote 7,482 facts (12 columns each) on 2026-11-04 and failed.
  it('writes more facts and evidence than one statement can carry', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const mailer = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: mailer.organization.id,
          workspaceId: mailer.workspace.id,
        };
        const home = await capture(runtime.db, 'https://mailer.test/', 'a');
        const candidates = Array.from({ length: 6000 }, (_, index) =>
          alias(
            { text: `Mailer alias ${String(index)}`, scope: 'product' },
            home.row.id,
            home.document.url,
          ),
        );

        await service(runtime, store).decide(
          scope,
          decideInput(MAILER, candidates, [home.document]),
        );

        const facts = await runtime.db
          .selectFrom('brand_facts')
          .select((eb) => eb.fn.countAll<string>().as('count'))
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('attribute', '=', 'alias')
          .executeTakeFirstOrThrow();
        const evidence = await runtime.db
          .selectFrom('brand_fact_evidence')
          .select((eb) => eb.fn.countAll<string>().as('count'))
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .executeTakeFirstOrThrow();
        expect(Number(facts.count)).toBe(6000);
        expect(Number(evidence.count)).toBe(6000);
      });
    });
  });

  it("blocks a run only on another of the workspace's open runs", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: mailer.organization.id,
        workspaceId: mailer.workspace.id,
      };
      for (const runId of [RUN_ID, OTHER_RUN_ID])
        // Sequential: rows of one workspace, inserted in order.
        await insertResearchRun(runtime.db, {
          ...scope,
          runId,
          trigger: 'weekly',
          inngestRunId: 'owner-run',
          now: NOW,
        });
      await endResearchRun(runtime.db, {
        ...scope,
        runId: RUN_ID,
        sources: [],
        failureCause: null,
        now: NOW,
      });
      const blocked = (runId: string | null) =>
        hasOtherResearchRunInProgress(runtime.db, { ...scope, runId });

      // Another run waits on the open row; the open row's own run does not,
      // and the ended row holds nobody.
      expect(await blocked('0194a1d8-2b3c-5d4e-8f50-6a7b8c9d0e11')).toBe(true);
      expect(await blocked(OTHER_RUN_ID)).toBe(false);
      // A person's edit has no row: any open row holds it.
      expect(await blocked(null)).toBe(true);
    });
  });

  // Fails if someone drops the package check from requestProbes: an npm
  // search for "Mailer" also lists other people's CLIs, which would then be
  // installed and read as Mailer's (decided 2026-11-06).
  it("asks a probe only for a CLI whose package the company's own pages install", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        await simulationAgentBuilder({ name: 'do-nothing' }).insert(runtime.db);
        // Mailer's llms.txt names its CLI (captured: mailer-llms.txt).
        const { row, document } = await capture(
          runtime.db,
          'https://mailer.test/llms.txt',
          'c',
        );
        await writeBlobOnce(store, {
          key: captureKey(row.sha256),
          body: Buffer.from('Install the CLI: npm install -g mailer-cli\n'),
          mediaType: 'text/plain',
        });
        const cli = (pkg: string): Candidate[] =>
          (
            [
              ['install_command', { command: `npm i -g ${pkg}@1.0.0` }],
              ['binary', { name: 'mailer' }],
              [
                'package_version',
                { version: '1.0.0', published_at: '2026-11-01' },
              ],
            ] as const
          ).map(([attribute, value]) => ({
            entity: { kind: 'cli', key: `npm:${pkg}` },
            attribute,
            value,
            link: null,
            source: {
              kind: 'capture',
              captureId: row.id,
              url: `https://registry.npmjs.org/${pkg}`,
              origin: 'page',
              excerpt: null,
            },
          }));

        const asked = await service(runtime, store).requestProbes(
          {
            orgId: '00000000-0000-0000-0000-000000000000',
            workspaceId: '00000000-0000-0000-0000-000000000000',
          },
          {
            candidates: [
              ...cli('mailer-cli'),
              ...cli('mailer-cli-unofficial-x'),
            ],
            documents: [document],
            company: MAILER,
            packages: [],
          },
        );

        expect(asked).toEqual([
          expect.objectContaining({
            installCommand: 'npm i -g mailer-cli@1.0.0',
          }),
        ]);
        expect(
          await runtime.db
            .selectFrom('simulation_install_probes')
            .select('install_command')
            .execute(),
        ).toEqual([{ install_command: 'npm i -g mailer-cli@1.0.0' }]);
      });
    });
  });

  // Fails if someone probes a CLI release whose package doesn't link back:
  // Buildrunner's llms.txt (captured) links its docs page
  // /buildrunner-cli/overview, and on 2026-11-07 that installed a stranger's
  // npm buildrunner-cli (captured: it names no repository) and filed the
  // commands of a Django-and-React scaffolder as Buildrunner's.
  it("asks no probe for a CLI whose package only shares the company's name", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const { row, document } = await capture(
          runtime.db,
          'https://www.buildrunner.test/llms.txt',
          'd',
        );
        await writeBlobOnce(store, {
          key: captureKey(row.sha256),
          body: readFileSync(
            new URL(
              '../fixtures/brand-vaults/buildrunner-llms.txt',
              import.meta.url,
            ),
          ),
          mediaType: 'text/plain',
        });
        await simulationAgentBuilder({ name: 'do-nothing' }).insert(runtime.db);
        const candidates: Candidate[] = (
          [
            ['install_command', { command: 'npm i -g buildrunner-cli@0.1.25' }],
            ['binary', { name: 'buildrunner' }],
            [
              'package_version',
              { version: '0.1.25', published_at: '2026-10-23T06:05:12.849Z' },
            ],
          ] as const
        ).map(([attribute, value]) => ({
          entity: { kind: 'cli', key: 'npm:buildrunner-cli' },
          attribute,
          value,
          link: null,
          source: {
            kind: 'capture',
            captureId: row.id,
            url: 'https://registry.npmjs.org/buildrunner-cli',
            origin: 'registry',
            excerpt: null,
          },
        }));

        const asked = await service(runtime, store).requestProbes(
          {
            orgId: '00000000-0000-0000-0000-000000000000',
            workspaceId: '00000000-0000-0000-0000-000000000000',
          },
          {
            candidates,
            documents: [document],
            company: { name: 'Buildrunner', domain: 'buildrunner.test' },
            packages: [
              {
                key: 'npm:buildrunner-cli',
                status: 'found',
                repository: null,
                registryName: null,
              },
            ],
          },
        );

        expect(asked).toEqual([]);
        expect(
          await runtime.db
            .selectFrom('simulation_install_probes')
            .select('install_command')
            .execute(),
        ).toEqual([]);
      });
    });
  });
});
