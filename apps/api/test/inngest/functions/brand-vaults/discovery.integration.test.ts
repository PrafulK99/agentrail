import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { storageProfileId, type BlobStore } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { AttemptAccess, SimulationSurface } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createBrandVaultAttemptFunction } from '../../../../src/inngest/functions/brand-vaults/attempt.js';
import { createBrandVaultGettingInFunction } from '../../../../src/inngest/functions/brand-vaults/getting-in.js';
import { createBrandVaultKeysFunction } from '../../../../src/inngest/functions/brand-vaults/keys.js';
import { createBrandVaultDiscoveryFunction } from '../../../../src/inngest/functions/brand-vaults/discovery.js';
import { createBrandVaultDiscoveryCancelledFunction } from '../../../../src/inngest/functions/brand-vaults/discovery-cancelled.js';
import { scopedRunRowId } from '../../../../src/inngest/functions/brand-vaults/discovery.js';
import type { AttemptService } from '../../../../src/modules/brand-vaults/attempts/attempt-service.js';
import { usesBrowserSession } from '../../../../src/modules/brand-vaults/attempts/attempt-repository.js';
import { createDiscoveryService } from '../../../../src/modules/brand-vaults/attempts/discovery-service.js';
import { insertCaptures } from '../../../../src/modules/brand-vaults/capture-repository.js';
import {
  endResearchRun,
  findNewestRun,
  insertResearchRun,
} from '../../../../src/modules/brand-vaults/repository.js';
import type { Candidate } from '../../../../src/modules/brand-vaults/research/candidate.js';
import { createResearchService } from '../../../../src/modules/brand-vaults/research/research-service.js';
import { createSnapshotReader } from '../../../../src/modules/brand-vaults/snapshot-reader.js';
import type {
  BrandVaultModel,
  BrandVaultModels,
  BrandVaultQuestion,
} from '../../../../src/ports/brand-vault-model.js';
import { RESOLVE_OUTPUT_SCHEMA } from '../../../../src/prompts/brand-vaults/resolve.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import { recordedBrandVaultModels } from '../../../../src/adapters/models/recording-model.js';
import { createModelCallRecorder } from '../../../../src/modules/model-spend/index.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import { envelope, jobReport } from '../../../support/brand-attempts.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';

/**
 * brand-vault-discovery on PostgreSQL with the real research service's
 * scoped begin, decide and publish (explore-attempts LLD D1–D11). Mailer's
 * first version holds one line, its API, its web app and one job found on
 * the public site. Getting in, keys and the attempt run are stand-ins that
 * write the rows the real ones would, as the keys function's test does; the
 * model answers the job lister from the inside document it is given.
 */

const NOW = new Date('2026-11-20T12:00:00.000Z');
const ACCESS_AT = '2026-11-20T11:00:00.000Z';
const LINE = 'transactional-email';
const JOB = `${LINE}/send-an-email`;
const INSIDE_LINE =
  'A person can send a broadcast, with the "Create broadcast" button.';

type Scope = { orgId: string; workspaceId: string };

async function withStore<T>(work: (store: BlobStore) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'discovery-store-'));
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

/** Mailer's first version, as a first fill would publish it. */
async function firstVersion(
  runtime: DatabaseRuntime,
  research: ReturnType<typeof createResearchService>,
  scope: Scope,
) {
  const [capture] = await insertCaptures(runtime.db, [
    {
      url: 'https://example.internal/',
      finalUrl: 'https://example.internal/',
      sha256: 'a'.repeat(64),
      fetchedAt: NOW,
    },
  ]);
  if (capture === undefined) throw new Error('no capture');
  const source = {
    kind: 'capture' as const,
    captureId: capture.id,
    url: 'https://example.internal/',
    origin: 'page' as const,
    excerpt: null,
  };
  const at = (
    entity: Candidate['entity'],
    attribute: Candidate['attribute'],
    value: Record<string, unknown>,
    link: Candidate['link'] = null,
  ): Candidate => ({ entity, attribute, value, link, source });
  const company = { kind: 'company' as const, key: 'example.internal' };
  const product = { kind: 'product' as const, key: LINE };
  const api = { kind: 'api' as const, key: 'api.example.internal' };
  const capability = { kind: 'capability' as const, key: JOB };
  const runId = '0641ca56-d797-5ab8-bb0c-6bb1e2625d66';
  // An hour before discovery's own runs, so those are the newest.
  const filledAt = new Date(NOW.getTime() - 3_600_000);
  await insertResearchRun(runtime.db, {
    ...scope,
    runId,
    trigger: 'first_fill',
    inngestRunId: 'owner-run',
    now: filledAt,
  });
  await research.decide(scope, {
    company: { name: 'Mailer', domain: 'example.internal' },
    candidates: [
      at(company, 'name', { text: 'Mailer' }),
      at(product, 'name', { text: 'Transactional email' }),
      at(product, 'belongs_to', {}, company),
      at(api, 'belongs_to', {}, product),
      at(api, 'host', { host: 'api.example.internal' }),
      at(
        { kind: 'web_app', key: 'example.internal' },
        'belongs_to',
        {},
        company,
      ),
      at({ kind: 'web_app', key: 'example.internal' }, 'host', {
        host: 'example.internal',
      }),
      // The line's own docs page, as the profile lists one for each line.
      at(
        { kind: 'docs', key: 'example.internal/docs/send-with-nodejs' },
        'belongs_to',
        {},
        product,
      ),
      at(
        { kind: 'docs', key: 'example.internal/docs/send-with-nodejs' },
        'host',
        {
          host: 'example.internal',
          path: '/docs/send-with-nodejs',
        },
      ),
      // The company's SDK, keyed by its package as the manifest reader keys it.
      at({ kind: 'sdk', key: 'npm:mailer' }, 'belongs_to', {}, company),
      at({ kind: 'sdk', key: 'npm:mailer' }, 'registry_package', {
        registry: 'npm',
        package: 'mailer',
        role: 'library',
      }),
      at(
        { kind: 'website', key: 'example.internal' },
        'belongs_to',
        {},
        company,
      ),
      at({ kind: 'website', key: 'example.internal' }, 'host', {
        host: 'example.internal',
      }),
      at(capability, 'job', { text: 'send an email' }),
      at(capability, 'belongs_to', {}, product),
      at(capability, 'done_on', {}, api),
    ],
    sameAs: [],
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
  const published = await research.publish(scope, null);
  await endResearchRun(runtime.db, {
    ...scope,
    runId,
    sources: [],
    failureCause: null,
    now: filledAt,
  });
  if (published.kind !== 'published') throw new Error('nothing published');
  return published.versionId;
}

const reply = (answer: unknown) => ({
  finished: true,
  stopReason: 'end_turn',
  text: JSON.stringify(answer),
  model: 'gpt-6-luna',
  // Each answer its own billed call.
  requestId: randomUUID(),
  usage: {
    inputTokens: 1_000,
    outputTokens: 100,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
});

/** The job lister finds one job in the inside document; resolve finds nothing the same. */
function insideModel(asked: string[]): BrandVaultModel {
  return {
    provider: 'azure',
    ask: (question: BrandVaultQuestion) => {
      if (question.schema === RESOLVE_OUTPUT_SCHEMA)
        return Promise.resolve(reply({ answers: [] }));
      const prompt = `${question.system}\n${question.user}`;
      asked.push(prompt);
      // The question's own part; the examples before it show every tag.
      const part = prompt.slice(prompt.lastIndexOf('<line>'));
      return Promise.resolve(
        reply({
          jobs: [
            {
              document: 'd1',
              quote: INSIDE_LINE,
              name: 'send a broadcast',
              importance: 3,
              ...(part.includes('<surfaces>') ? { surfaces: [] } : {}),
              ...(part.includes('<situations>') ? { serves: null } : {}),
              needs_first: null,
              pages: [],
            },
          ],
        }),
      );
    },
  };
}

function exploreReport() {
  return {
    result: 'done',
    sections: [
      {
        name: 'Broadcasts',
        url: 'https://example.internal/broadcasts',
        line: 'Transactional email',
        purpose: 'emails sent to a whole audience',
        canDo: [
          { text: 'send a broadcast', control: 'button "Create broadcast"' },
        ],
        needsPlan: false,
        event: { file: 'pages', seq: 1 },
      },
    ],
    tools: [],
    resources: [],
    prompts: [],
    commands: [],
    cli: null,
    notOpened: [],
    forcedFirst: null,
    stoppedReason: null,
    stoppedBy: null,
    notMadeReason: null,
    endedEvent: null,
    leftBehind: [],
  };
}

const LOCATED = {
  result: 'located',
  outcome: null,
  steps: [
    {
      action: 'Read the API reference',
      where: 'https://example.internal/docs/api-reference',
      saw: 'POST /emails',
      event: { file: 'stream', seq: 2 },
      found: {
        kind: 'request',
        method: 'POST',
        host: 'api.example.internal',
        path: '/emails',
      },
    },
  ],
};

async function setUp(
  runtime: DatabaseRuntime,
  store: BlobStore,
  options: {
    /** Getting in's overall state, over every line. */
    readonly gettingIn: 'signed_in' | 'refused';
    /**
     * The web app's line got in: its browser is signed in. Unset, as the
     * overall state says.
     */
    readonly webAppSignedIn?: boolean;
    /** The first job attempt finds the product signed it out. */
    readonly firstJobSignedOut?: boolean;
    /** The surfaces each job is attempted on. */
    readonly surfaces: readonly SimulationSurface[];
    /** Why discovery runs: the first research by default. */
    readonly reason?: 'first_publish' | 'refresh';
  },
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  let tick = 0;
  // Mailer's own workspace: the scoped decide keys the company by its site.
  await runtime.db
    .updateTable('workspaces')
    .set({
      name: 'Mailer',
      website_url: 'https://example.internal',
      normalized_domain: 'example.internal',
    })
    .where('id', '=', scope.workspaceId)
    .execute();
  const research = createResearchService({
    database: runtime.db,
    store,
    findGithubInstallation: () => Promise.resolve(undefined),
    wikidata: { companyItems: () => Promise.resolve(null) },
    addresses: { addressesOf: () => Promise.resolve([]) },
    // A second further on each read, as time passes between a run's start,
    // its publish and its end.
    now: () => new Date(NOW.getTime() + 1000 * (tick += 1)),
  });
  const firstVersionId = await firstVersion(runtime, research, scope);
  const snapshots = createSnapshotReader({ database: runtime.db, store });

  const calls = {
    opens: [] as {
      kind: string;
      surface: string | null;
      capabilityKey: string | null;
      /** Unended lane rows when this one opened. */
      laneUnended: number;
      /** The job keys the published record held when this one opened. */
      jobsPublished: string[];
    }[],
    keys: 0,
    renewals: 0,
    asked: [] as string[],
    sentIds: [] as string[],
    sent: [] as SentEvent[],
    /** Each run id the engine ran an execution under, and the invokes' data. */
    runIds: new Set<string>(),
    invoked: new Map<string, unknown>(),
  };
  const publishedJobs = async () => {
    const versionId = await snapshots.currentVersionId(scope);
    if (versionId === undefined) return [];
    const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
    return snapshot.products.flatMap((product) =>
      product.capabilities
        .filter(({ facts }) => (facts.job ?? []).length > 0)
        .map(({ key }) => key),
    );
  };

  const attempts = {
    open: async (
      _scope: unknown,
      attempt: {
        kind: 'explore' | 'job';
        productKey: string | null;
        capabilityKey: string | null;
        surface: SimulationSurface;
      },
    ) => {
      const unended = await runtime.db
        .selectFrom('brand_attempts')
        .select(['kind', 'surface'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('ended_at', 'is', null)
        .execute();
      calls.opens.push({
        kind: attempt.kind,
        surface: attempt.surface,
        capabilityKey: attempt.capabilityKey,
        laneUnended: unended.filter((row) => usesBrowserSession(row)).length,
        jobsPublished: await publishedJobs(),
      });
      const row = await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: attempt.kind,
          product_key: attempt.productKey,
          capability_key: attempt.capabilityKey,
          surface: attempt.surface,
          started_at: NOW,
          record_prefix: 'attempts/x/',
          model: 'anthropic:claude-opus-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { kind: 'opened' as const, attemptId: row.id };
    },
  } as unknown as AttemptService;

  // The invoked attempt reports: an explore maps the web app; a job
  // locates its path on the API, or on the web app.
  const report = async () => {
    const rows = await runtime.db
      .selectFrom('brand_attempts')
      .select(['id', 'kind', 'surface'])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('ended_at', 'is', null)
      .execute();
    const jobsEnded = await runtime.db
      .selectFrom('brand_attempts')
      .select('id')
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('kind', '=', 'job')
      .where('ended_at', 'is not', null)
      .execute();
    for (const row of rows) {
      const signedOut =
        options.firstJobSignedOut === true &&
        row.kind === 'job' &&
        jobsEnded.length === 0;
      const agent =
        row.kind === 'explore'
          ? exploreReport()
          : signedOut
            ? jobReport({
                result: 'not_made',
                outcome: null,
                notMadeReason: 'signed_out',
                notMadeBecause: 'The product asked to sign in again.',
                endedEvent: { file: 'stream', seq: 3 },
              })
            : jobReport(
                row.surface === 'web_app'
                  ? {
                      ...LOCATED,
                      steps: [
                        {
                          ...LOCATED.steps[0],
                          found: {
                            kind: 'browser',
                            host: 'example.internal',
                            path: '/emails',
                            control: 'button "Send email"',
                          },
                        },
                      ],
                    }
                  : LOCATED,
              );
      await runtime.db
        .updateTable('brand_attempts')
        .set({
          ended_at: new Date(NOW.getTime() + 60_000),
          result: agent.result as 'done' | 'located' | 'not_made',
          report: JSON.stringify(envelope({ agent })),
        })
        .where('id', '=', row.id)
        .execute();
    }
    return null;
  };

  const client = new Inngest({
    id: 'discovery-test',
    logger: pino({ enabled: false }),
  });
  const stub = (id: string) =>
    client.createFunction(
      { id, triggers: [{ event: `test/${id}` }] },
      () => null,
    );
  const access = (
    _scope: unknown,
    productKey: string | null,
    surface: SimulationSurface,
  ): Promise<AttemptAccess> => {
    if (surface === 'api' && productKey === LINE)
      return Promise.resolve({
        environment: { MAILER_API_KEY: 're_test_0195b2aa' },
        secrets: ['re_test_0195b2aa'],
        howSupplied: 'The key is in MAILER_API_KEY.',
        accessAt: ACCESS_AT,
      });
    if (
      surface === 'web_app' &&
      (options.webAppSignedIn ?? options.gettingIn === 'signed_in')
    )
      return Promise.resolve({
        browserState: {
          signedInUrl: 'https://example.internal/emails',
          cookies: [],
          origins: [],
          savedAt: ACCESS_AT,
        },
        secrets: [],
        howSupplied: 'The browser is already signed in.',
        accessAt: ACCESS_AT,
      } as unknown as AttemptAccess);
    return Promise.resolve('none');
  };
  const discovery = createDiscoveryService({
    database: runtime.db,
    records: store,
    snapshots,
    access,
    hasHandedLogin: () => Promise.resolve(false),
    // The mix runs every published job on each given surface.
    attemptOrder: async () =>
      (await publishedJobs()).flatMap((capabilityKey) =>
        options.surfaces.map((surface) => ({
          productKey: LINE,
          capabilityKey,
          surface,
          asks: 'running' as const,
        })),
      ),
    storedUnderstanding: (s, productKey) =>
      research.storedUnderstanding(s, productKey),
    now: () => NOW,
  });
  const model = insideModel(calls.asked);
  const role = {
    model,
    modelId: 'gpt-6-luna',
    layout: 'documents_first' as const,
  };
  const models: BrandVaultModels = {
    profile: model,
    siteReader: role,
    jobLister: role,
    steps: model,
    resolve: model,
    extraction: model,
  };
  const discoveryFunction = createBrandVaultDiscoveryFunction(client, {
    research,
    discovery,
    attempts,
    attemptFunction: stub('brand-vault-attempt'),
    gettingInFunction: stub('brand-vault-getting-in'),
    keysFunction: stub('brand-vault-keys'),
    modelsFor: (attribution) =>
      recordedBrandVaultModels(models, {
        record: createModelCallRecorder({ database: runtime.db }),
        attribution,
      }),
    telemetry: createNoopTelemetry(),
    heldWaitMs: 1_500_000,
  });
  const invokes = Array.from({ length: 6 }, (_, round) =>
    Array.from({ length: 3 }, (__, index) => [
      {
        id: `attempt-${String(round)}-${String(index)}`,
        handler: report,
      },
    ]).flat(),
  ).flat();
  const run = () =>
    new InngestTestEngine({
      function: discoveryFunction,
      steps: [
        {
          id: 'getting-in',
          handler: () => ({
            state: options.gettingIn,
            attemptIds: [],
            surfaces: [],
          }),
        },
        {
          id: 'getting-in-again',
          handler: () => {
            calls.renewals += 1;
            return { state: options.gettingIn, attemptIds: [], surfaces: [] };
          },
        },
        {
          id: 'keys',
          handler: () => {
            calls.keys += 1;
            return { attemptIds: [], surfaces: [] };
          },
        },
        ...Array.from({ length: 4 }, (_, round) => ({
          id: `explore-${String(round)}`,
          handler: report,
        })),
        ...invokes,
        { id: 'send-ended-explored', handler: () => ({ ids: ['e1'] }) },
        { id: 'send-ended-attempted', handler: () => ({ ids: ['e2'] }) },
        { id: 'send-settled', handler: () => ({ ids: ['s1'] }) },
      ],
      transformCtx: (ctx) => ({
        ...ctx,
        runId: (() => {
          calls.runIds.add(ctx.runId);
          return ctx.runId;
        })(),
        step: {
          ...ctx.step,
          invoke: vi.fn((id: string, options: { data?: unknown }) => {
            if (!calls.invoked.has(id)) calls.invoked.set(id, options.data);
            return ctx.step.invoke(id, options as never);
          }) as unknown as typeof ctx.step.invoke,
          // A mocked wait's event fails Inngest's own validation in the
          // test engine, so the wait is answered here: at its timeout.
          waitForEvent: vi.fn(() =>
            Promise.resolve(null),
          ) as unknown as typeof ctx.step.waitForEvent,
          // Every event the run sends, in order, once per send step.
          sendEvent: vi.fn((id: string, payload: unknown) => {
            if (!calls.sentIds.includes(id)) {
              calls.sentIds.push(id);
              calls.sent.push(payload as SentEvent);
            }
            return ctx.step.sendEvent(id, payload as never);
          }) as unknown as typeof ctx.step.sendEvent,
        },
      }),
    }).execute({
      events: [
        {
          name: 'brand-vault/attempts.requested',
          data: {
            schemaVersion: 1,
            ...scope,
            reason: options.reason ?? 'first_publish',
            scope: { kind: 'everything_due' },
          },
        },
      ],
    });
  return {
    scope,
    calls,
    run,
    firstVersionId,
    research,
    client,
    discoveryFunction,
  };
}

interface SentEvent {
  readonly name: string;
  readonly data: Record<string, unknown>;
}

/** The events a run with no context of ours sent, from the engine's own mock. */
const sent = (ctx: unknown) =>
  (
    ctx as { step: { sendEvent: { mock: { calls: unknown[][] } } } }
  ).step.sendEvent.mock.calls.map((call) => call[1] as SentEvent);

async function liveFacts(runtime: DatabaseRuntime, scope: Scope) {
  return runtime.db
    .selectFrom('brand_facts as fact')
    .innerJoin('brand_entities as entity', 'entity.id', 'fact.entity_id')
    .leftJoin('brand_fact_evidence as evidence', 'evidence.fact_id', 'fact.id')
    .select([
      'entity.kind',
      'entity.key',
      'fact.attribute',
      'fact.value',
      'fact.status',
      'evidence.origin',
    ])
    .where('fact.org_id', '=', scope.orgId)
    .where('fact.workspace_id', '=', scope.workspaceId)
    .where('fact.status', '=', 'live')
    .execute();
}

describe('brand-vault-discovery', () => {
  // Fails if someone sends version.published from discovery (generation
  // would run twice), skips attempts.settled, lets the scoped decide delete
  // a fact with a public source, or explores a web app with no signed-in
  // browser. Keys is still asked: it picks only the lines that got in.
  it('after a refused getting in, attempts what a stored key opens, writes it as an attempt fact, publishes and settles once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          surfaces: ['api'],
        });
        const before = await liveFacts(runtime, h.scope);
        const { result, error } = await h.run();
        expect(error).toBeUndefined();

        expect(h.calls.keys).toBe(1);
        expect(
          h.calls.opens.map(({ kind, surface }) => [kind, surface]),
        ).toEqual([['job', 'api']]);
        const after = await liveFacts(runtime, h.scope);
        // Every public fact still stands.
        for (const fact of before)
          expect(after).toContainEqual(expect.objectContaining(fact));
        expect(after).toContainEqual(
          expect.objectContaining({
            kind: 'capability',
            key: JOB,
            attribute: 'operation',
            value: { op: 'POST /emails' },
            origin: 'attempt',
          }),
        );
        const events = h.calls.sent;
        expect(events.map(({ name }) => name)).toEqual([
          'brand-vault/research.ended',
          'brand-vault/attempts.settled',
        ]);
        const settled = events.at(-1)?.data;
        expect(settled?.versionId).toEqual(
          (result as { versionId: string }).versionId,
        );
        expect(settled?.versionId).not.toEqual(h.firstVersionId);
        const runs = await runtime.db
          .selectFrom('brand_research_runs')
          .select(['trigger', 'ended_at', 'failure_cause'])
          .where('org_id', '=', h.scope.orgId)
          .where('workspace_id', '=', h.scope.workspaceId)
          .where('trigger', '=', 'attempts')
          .execute();
        expect(runs).toHaveLength(1);
        expect(runs[0]?.failure_cause).toBeNull();
        expect(runs[0]?.ended_at).not.toBeNull();
        const weighed = await runtime.db
          .selectFrom('brand_attempts')
          .select('research_run_id')
          .where('org_id', '=', h.scope.orgId)
          .where('workspace_id', '=', h.scope.workspaceId)
          .execute();
        expect(
          weighed.every(({ research_run_id }) => research_run_id !== null),
        ).toBe(true);
      });
    });
  });

  // 2026-11-30: the weekly refresh's discovery signed up as if it were the
  // first research. Fails if someone lets a refresh's getting in make an
  // account.
  it('lets only the first research make an account', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          surfaces: ['api'],
          reason: 'refresh',
        });
        const { error } = await h.run();
        expect(error).toBeUndefined();
        expect(h.calls.invoked.get('getting-in')).toMatchObject({
          reason: 'discovery',
          canSignUp: false,
        });
      });
    });
  });

  // Fails if someone gates the retry after a stale sign-in on getting in's
  // overall state again: one refused line makes it refused, and a pair whose
  // access is usable once more (here a stored key) must still be tried once
  // more; a second sign-out stands.
  it('tries a signed-out pair once more after getting in again, whatever the overall state', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          firstJobSignedOut: true,
          surfaces: ['api'],
        });
        const { error } = await h.run();
        expect(error).toBeUndefined();
        expect(h.calls.renewals).toBe(1);
        // Renewing a login that signed out never makes an account, even in
        // the first research's discovery. Fails if someone lets the mid-run
        // getting in sign up.
        expect(h.calls.invoked.get('getting-in')).toMatchObject({
          canSignUp: true,
        });
        expect(h.calls.invoked.get('getting-in-again')).toMatchObject({
          canSignUp: false,
        });
        expect(h.calls.opens.filter(({ kind }) => kind === 'job')).toHaveLength(
          2,
        );
      });
    });
  });

  // Fails if someone reads a website attempt's signed_out as a login to
  // renew: it is signed out by design (a job that needs an account), so
  // getting in would run again and the same attempt be made once more.
  it('does not get in again for a website job that needs an account', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          firstJobSignedOut: true,
          surfaces: ['website'],
        });
        const { error } = await h.run();
        expect(error).toBeUndefined();
        expect(h.calls.renewals).toBe(0);
        expect(
          h.calls.opens.filter(({ kind }) => kind === 'job'),
        ).toMatchObject([{ surface: 'website' }]);
      });
    });
  });

  // Fails if someone gates keys or explores on getting in's overall state
  // again: in a company where one line is refused (a waitlist), the line
  // that got in must still get its keys and its explore (checkpoint 2's
  // seam review, 2026-11-21).
  it('explores the line that got in when another line is refused', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          webAppSignedIn: true,
          surfaces: ['web_app'],
        });
        const { error } = await h.run();
        expect(error).toBeUndefined();
        expect(h.calls.keys).toBe(1);
        expect(h.calls.opens[0]).toMatchObject({
          kind: 'explore',
          surface: 'web_app',
        });
      });
    });
  });

  // Fails if someone opens a job found inside before its job fact is
  // published (D6's builder has no words for it), stops giving the job
  // lister the inside documents labelled signed_in_view (PR #814's
  // screen-operations rule would never apply), or runs two attempts of the
  // signed-in lane at once. Fails too if someone stops recording the job
  // lister's and resolve's spend, or records it against a run row that may
  // never exist.
  it('explores the web app, lists its job, publishes it, then attempts it, one lane attempt at a time', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'signed_in',
          // Lane attempts only: the test engine runs a step after several
          // parallel invokes more than once, which Inngest never does.
          surfaces: ['web_app'],
        });
        const { error } = await h.run();
        expect(error).toBeUndefined();

        expect(h.calls.keys).toBe(1);
        // Getting in and keys carry this run's id, so cancelling discovery
        // cancels them (and, through their own cancels, their attempts).
        for (const id of ['getting-in', 'keys'])
          expect([...h.calls.runIds]).toContain(
            (h.calls.invoked.get(id) as { parentRunId?: string }).parentRunId,
          );
        // The job lister read the inside document with the screen rule.
        expect(
          h.calls.asked.some((prompt) => prompt.includes(INSIDE_LINE)),
        ).toBe(true);
        expect(
          h.calls.asked.every((prompt) =>
            prompt.includes('operating a screen of the signed-in product'),
          ),
        ).toBe(true);
        // SDKs are research sources, never surfaces where a job is done.
        expect(
          h.calls.asked.some((prompt) => prompt.includes('sdk, npm:mailer')),
        ).toBe(false);
        // Never a docs page, the line's own included: fails if someone lists
        // a line's docs surface to the job lister (checkpoint 5 filed thirteen
        // of Buildrunner's jobs on a line's docs page).
        expect(
          h.calls.asked.some((prompt) =>
            prompt.includes('docs, example.internal/docs/send-with-nodejs'),
          ),
        ).toBe(false);
        const [first, ...jobs] = h.calls.opens;
        expect(first).toMatchObject({ kind: 'explore', surface: 'web_app' });
        const broadcast = `${LINE}/send-a-broadcast`;
        const insideOpens = jobs.filter(
          ({ capabilityKey }) => capabilityKey === broadcast,
        );
        expect(insideOpens).toHaveLength(1);
        for (const open of insideOpens)
          expect(open.jobsPublished).toContain(broadcast);
        // A web-app attempt opens only when no other lane attempt is unended.
        for (const open of jobs.filter(({ surface }) => surface === 'web_app'))
          expect(open.laneUnended).toBe(0);
        expect(
          jobs.filter(({ surface }) => surface === 'web_app'),
        ).toHaveLength(2);
        const spend = await runtime.db
          .selectFrom('model_spend')
          .select(['feature', 'source', 'resource_type', 'resource_id'])
          .where('org_id', '=', h.scope.orgId)
          .where('workspace_id', '=', h.scope.workspaceId)
          .execute();
        expect(spend.length).toBeGreaterThan(0);
        expect(new Set(spend.map((row) => JSON.stringify(row)))).toEqual(
          new Set([
            JSON.stringify({
              feature: 'brand_discovery',
              source: 'question',
              resource_type: null,
              resource_id: null,
            }),
          ]),
        );
      });
    });
  });
});

describe('brand-vault-discovery-cancelled', () => {
  const cancel = (h: Awaited<ReturnType<typeof setUp>>, inngestRunId: string) =>
    new InngestTestEngine({
      function: createBrandVaultDiscoveryCancelledFunction(h.client, {
        research: h.research,
        discoveryFunction: h.discoveryFunction,
      }),
      steps: [
        { id: 'send-ended-explored', handler: () => ({ ids: ['e1'] }) },
        { id: 'send-ended-attempted', handler: () => ({ ids: ['e2'] }) },
        { id: 'send-settled', handler: () => ({ ids: ['s1'] }) },
      ],
    }).execute({
      events: [
        {
          name: 'inngest/function.cancelled',
          data: {
            function_id: 'discovery-test-brand-vault-discovery',
            run_id: inngestRunId,
            event: {
              name: 'brand-vault/attempts.requested',
              data: {
                schemaVersion: 1,
                ...h.scope,
                reason: 'first_publish',
                scope: { kind: 'everything_due' },
              },
            },
          },
        },
      ],
    });

  // Fails if a cancelled discovery leaves its scoped research row running
  // (every later research run of the workspace would wait on it), if the
  // Brand Vault page's read stops leaving out discovery's scoped runs, or if
  // a run that published nothing says it settled.
  it('fails the scoped run a cancelled discovery left open, and sends nothing when it published nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          surfaces: [],
        });
        const inngestRunId = '01JDISCOVERYRUN';
        const rowId = scopedRunRowId(inngestRunId, 'attempted');
        await h.research.beginAttempts(h.scope, rowId, inngestRunId);
        const { ctx, error } = await cancel(h, inngestRunId);
        expect(error).toBeUndefined();
        const row = await runtime.db
          .selectFrom('brand_research_runs')
          .select(['ended_at', 'failure_cause'])
          .where('id', '=', rowId)
          .executeTakeFirstOrThrow();
        expect(row.ended_at).not.toBeNull();
        expect(row.failure_cause).not.toBeNull();
        // Nothing of ours on the Brand Vault page: its newest run is still
        // the first fill (explore-attempts LLD finding 8).
        const newest = await findNewestRun(runtime.db, h.scope);
        expect(newest?.failure_cause).toBeNull();
        expect(newest?.ended_at).not.toBeNull();
        expect(sent(ctx).map(({ name }) => name)).not.toContain(
          'brand-vault/attempts.settled',
        );
      });
    });
  });

  // Fails if someone sends no version, or none at all, for a run that
  // published one before it ended: the attempts that settled are real and
  // workflows can be written from them (the parent's ruling, 2026-11-21).
  it('settles with the version a cancelled discovery had already published', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const h = await setUp(runtime, store, {
          gettingIn: 'refused',
          surfaces: [],
        });
        const inngestRunId = '01JDISCOVERYRUN2';
        // The first scoped decide published a version and ended.
        const explored = scopedRunRowId(inngestRunId, 'explored');
        await h.research.beginAttempts(h.scope, explored, inngestRunId);
        const line = await runtime.db
          .selectFrom('brand_entities')
          .select('id')
          .where('workspace_id', '=', h.scope.workspaceId)
          .where('kind', '=', 'product')
          .where('key', '=', LINE)
          .executeTakeFirstOrThrow();
        await runtime.db
          .insertInto('brand_facts')
          .values({
            ...{ org_id: h.scope.orgId, workspace_id: h.scope.workspaceId },
            entity_id: line.id,
            attribute: 'plan_limit',
            value: JSON.stringify({
              text: 'Dedicated IPs (https://example.internal/dedicated-ips)',
            }),
            status: 'live',
            status_changed_at: NOW,
          })
          .execute();
        const published = await h.research.publish(h.scope, null);
        expect(published.kind).toBe('published');
        await h.research.endRun({ ...h.scope, runId: explored }, []);
        // The second was in progress when an operator cancelled the run.
        await h.research.beginAttempts(
          h.scope,
          scopedRunRowId(inngestRunId, 'attempted'),
          inngestRunId,
        );

        const { ctx, error } = await cancel(h, inngestRunId);

        expect(error).toBeUndefined();
        const settled = sent(ctx).find(
          ({ name }) => name === 'brand-vault/attempts.settled',
        );
        expect(settled?.data.versionId).toBe(
          published.kind === 'published' ? published.versionId : 'none',
        );
      });
    });
  });
});

describe('cancelling discovery', () => {
  // Fails if someone drops the cancel rule from getting in or keys: a
  // cancelled discovery would leave their sandboxes running to their budget.
  it('cancels getting in and keys by the rule an attempt is cancelled by', () => {
    const client = new Inngest({
      id: 'cancel-test',
      logger: pino({ enabled: false }),
    });
    const attempt = createBrandVaultAttemptFunction(client, {
      attempts: {} as AttemptService,
      marginMs: 0,
      telemetry: createNoopTelemetry(),
    });
    const deps = {
      database: {} as DatabaseRuntime['db'],
      attempts: {} as AttemptService,
      attemptFunction: attempt,
      tokenKey: Buffer.alloc(32),
      heldWaitMs: 0,
    };
    for (const fn of [
      createBrandVaultGettingInFunction(client, { ...deps, inbox: undefined }),
      createBrandVaultKeysFunction(client, deps),
    ])
      expect(fn.opts.cancelOn).toEqual(attempt.opts.cancelOn);
    expect(attempt.opts.cancelOn).toEqual([
      {
        event: 'inngest/function.cancelled',
        if: 'async.data.run_id == event.data.parentRunId',
      },
      {
        event: 'admin/organization.runs-stopped',
        if: 'async.data.orgId == event.data.orgId',
      },
    ]);
  });
});
