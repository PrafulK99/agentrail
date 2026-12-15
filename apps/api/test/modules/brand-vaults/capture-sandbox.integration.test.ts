import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BlobBackendError,
  blobKey,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { CaptureResult } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { mintCaptureToken } from '@agentrail/simulation-tokens';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { errorHandlerPlugin } from '../../../src/errors/error-handler.js';
import { createReadinessExecutionService } from '../../../src/modules/agent-readiness/execution-service.js';
import { captureInternalRoutes } from '../../../src/modules/brand-vaults/capture-internal-routes.js';
import {
  claimWaitingCaptureRequests,
  countCaptureRequestWork,
  insertCaptureRequest,
} from '../../../src/modules/brand-vaults/capture-repository.js';
import {
  CAPTURE_NOT_STARTED_CAUSE,
  CAPTURE_STORAGE_REFUSED_CAUSE,
  createCaptureSandboxService,
} from '../../../src/modules/brand-vaults/capture-service.js';
import type { CaptureReportedPublisher } from '../../../src/modules/brand-vaults/version-events.js';
import type { Telemetry } from '../../../src/observability/reporter.js';
import { requestContextPlugin } from '../../../src/plugins/request-context.js';
import {
  CaptureSandboxBusyError,
  CaptureSandboxStartError,
  type CaptureSandboxes,
} from '../../../src/ports/capture-sandbox.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * A capture request read in a Vercel Sandbox (capture-to-sandbox LLD, B3):
 * the worker never takes it, the capture function's start claims it, and the
 * sandbox's two routes store the same objects and write the same rows the
 * worker's report writes. PostgreSQL and a folder store are real; Vercel is
 * a fake port.
 */

const SECRET = 'the-api-alone-holds-this-discovery-secret-0123456789';
const NOW = new Date('2026-11-20T12:00:00.000Z');
const PAGE = '<html>Mailer pricing</html>';
const PAGE_SHA = createHash('sha256').update(PAGE).digest('hex');

const telemetry: Telemetry = {
  captureException: () => undefined,
  startCheckIn: () => 'check-in',
  checkIn: () => undefined,
  flush: () => Promise.resolve(true),
};

type StartAnswer = 'started' | 'busy' | 'refused';

function fakeSandboxes(
  answers: StartAnswer[] = [],
  during: { onStart?: () => Promise<void> } = {},
) {
  const queue = [...answers];
  const starts: Parameters<CaptureSandboxes['start']>[0][] = [];
  const stops: string[] = [];
  const sandboxes: CaptureSandboxes = {
    start: async (input) => {
      starts.push(input);
      await during.onStart?.();
      const answer = queue.shift() ?? 'started';
      if (answer === 'busy')
        throw new CaptureSandboxBusyError('Vercel asked to wait', undefined);
      if (answer === 'refused')
        throw new CaptureSandboxStartError('Vercel refused the token');
    },
    stop: (id) => {
      stops.push(id);
      return Promise.resolve();
    },
  };
  return { sandboxes, starts, stops };
}

async function withHarness(
  test: (h: Awaited<ReturnType<typeof harness>>) => Promise<void>,
  answers: StartAnswer[] = [],
  storeAs: (store: BlobStore) => BlobStore = (store) => store,
) {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const root = await mkdtemp(join(tmpdir(), 'capture-sandbox-'));
    try {
      await test(await harness(runtime, root, answers, storeAs));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

async function harness(
  runtime: DatabaseRuntime,
  root: string,
  answers: StartAnswer[],
  storeAs: (store: BlobStore) => BlobStore,
) {
  const store = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('evidence'),
    rootDirectory: root,
  });
  const published: unknown[] = [];
  const publishing = { fails: false };
  const publisher: CaptureReportedPublisher = {
    publish: (event) => {
      if (publishing.fails)
        return Promise.reject(new Error('Inngest did not answer'));
      published.push(event);
      return Promise.resolve();
    },
  };
  const during: { onStart?: () => Promise<void> } = {};
  const fake = fakeSandboxes(answers, during);
  const captures = createCaptureSandboxService({
    database: runtime.db,
    store: storeAs(store),
    sandboxes: fake.sandboxes,
    publisher,
    settings: {
      tokenSecret: SECRET,
      publicUrl: 'https://api.captures.test/',
      marginSeconds: 300,
    },
    now: () => NOW,
  });
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const request = async () => {
    const run = await runtime.db
      .insertInto('brand_research_runs')
      .values({ ...toRow(scope), trigger: 'first_fill', started_at: NOW })
      .returning('id')
      .executeTakeFirstOrThrow();
    const row = await insertCaptureRequest(runtime.db, {
      ...scope,
      researchRunId: run.id,
      urls: [{ url: 'https://mailer.test/pricing', kind: 'pricing' }],
      now: NOW,
    });
    return row.id;
  };
  const rowOf = (id: string) =>
    runtime.db
      .selectFrom('brand_capture_requests')
      .select(['state', 'claimed_at', 'results', 'failure_cause'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  return {
    runtime,
    store,
    captures,
    fake,
    during,
    published,
    publishing,
    publisher,
    scope,
    request,
    rowOf,
  };
}

const toRow = (scope: { orgId: string; workspaceId: string }) => ({
  org_id: scope.orgId,
  workspace_id: scope.workspaceId,
});

type Harness = Awaited<ReturnType<typeof harness>>;

async function routesApp(h: Harness) {
  const failures: Error[] = [];
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry });
  await app.register(captureInternalRoutes, {
    captures: h.captures,
    reportFailure: (error) => failures.push(error),
  });
  return { app, failures };
}

function tokenFor(
  scope: { orgId: string; workspaceId: string },
  captureRequestId: string,
) {
  return `Bearer ${mintCaptureToken({
    secret: SECRET,
    captureRequestId,
    ...scope,
    // Tokens are checked against the real clock.
    expiresAt: new Date(Date.now() + 60 * 60_000),
  })}`;
}

const putDocument = (id: string, name: string, body: string, auth: string) => ({
  method: 'PUT' as const,
  url: `/internal/brand-captures/${id}/documents/${name}`,
  payload: body,
  headers: { 'content-type': 'application/octet-stream', authorization: auth },
});

const RESULTS: CaptureResult[] = [
  {
    url: 'https://mailer.test/pricing',
    finalUrl: 'https://mailer.test/pricing',
    status: 'read',
    sha256: PAGE_SHA,
  },
];

describe('the worker on sandbox', () => {
  it('is handed no capture request, and counts none, waiting or running', async () => {
    // Fails if someone drops the path guard from the claim or the count: a
    // request a sandbox reads would be read twice, or hold a worker slot.
    await withHarness(async (h) => {
      const waiting = await h.request();
      const running = await h.request();
      await h.captures.start(h.scope, running);
      expect((await h.rowOf(waiting)).state).toBe('waiting');

      const claimed = await h.runtime.db.transaction().execute((tx) =>
        claimWaitingCaptureRequests(tx, {
          limit: 5,
          now: NOW,
          path: 'sandbox',
          claimKey: randomUUID(),
        }),
      );
      expect(claimed).toEqual([]);
      expect(await countCaptureRequestWork(h.runtime.db, 'sandbox')).toEqual({
        waiting: 0,
        running: 0,
        oldest: null,
      });
      expect(
        await countCaptureRequestWork(h.runtime.db, 'worker'),
      ).toMatchObject({ waiting: 1, running: 1 });
    });
  });
});

describe("the capture function's start", () => {
  it("claims the request and starts its sandbox with the request's urls and a token on its own routes only", async () => {
    // Fails if someone starts the sandbox without claiming (research's
    // silence would never count) or widens the token's path.
    await withHarness(async (h) => {
      const id = await h.request();
      expect(await h.captures.start(h.scope, id)).toEqual({
        kind: 'started',
        timeLimitMs: 15 * 60_000,
      });
      expect(await h.rowOf(id)).toMatchObject({
        state: 'running',
        claimed_at: NOW,
      });
      const [start] = h.fake.starts;
      expect(start?.input).toMatchObject({
        captureRequestId: id,
        urls: [{ url: 'https://mailer.test/pricing', kind: 'pricing' }],
        reportOrigin: 'https://api.captures.test',
      });
      expect(start?.credentialHeaders).toEqual([
        expect.objectContaining({
          host: 'api.captures.test',
          pathPrefix: `/internal/brand-captures/${id}/`,
        }),
      ]);
    });
  });

  it('puts a request Vercel asked to wait on back to waiting, unclaimed', async () => {
    // Fails if someone leaves it running: research would end it for silence
    // while it only waited on Vercel.
    await withHarness(
      async (h) => {
        const id = await h.request();
        const outcome = await h.captures.start(h.scope, id);
        expect(outcome.kind).toBe('busy');
        expect(await h.rowOf(id)).toMatchObject({
          state: 'waiting',
          claimed_at: null,
        });
        expect((await h.captures.start(h.scope, id)).kind).toBe('started');
      },
      ['busy'],
    );
  });

  it('leaves a refused start to the function, which ends it with the worker cause and wakes research', async () => {
    // Fails if someone ends a refused request without a cause (research
    // would read no pages as unreadable pages) or forgets to wake research.
    await withHarness(
      async (h) => {
        const id = await h.request();
        expect((await h.captures.start(h.scope, id)).kind).toBe('not_started');
        await h.captures.endUnstarted(h.scope, id);
        expect(await h.rowOf(id)).toMatchObject({
          state: 'ended',
          failure_cause: CAPTURE_NOT_STARTED_CAUSE,
        });
        expect(h.published).toEqual([
          expect.objectContaining({
            data: expect.objectContaining({ captureRequestId: id }) as unknown,
          }),
        ]);
      },
      ['refused'],
    );
  });

  it('stops a sandbox whose request ended while Vercel was starting it', async () => {
    // Fails if someone drops the check after the start: a run cancelled
    // during the create leaves its sandbox running to its time limit.
    await withHarness(async (h) => {
      const id = await h.request();
      h.during.onStart = async () => {
        await h.runtime.db
          .updateTable('brand_capture_requests')
          .set({ state: 'ended', failure_cause: 'cancelled', ended_at: NOW })
          .where('id', '=', id)
          .execute();
      };
      expect(await h.captures.start(h.scope, id)).toEqual({ kind: 'ended' });
      expect(h.fake.stops).toEqual([id]);
    });
  });

  it('ends a request the function gave up on only while it is still waiting', async () => {
    // Fails if someone ends a running request here: its sandbox may still
    // report, and research's silence rule is the one that ends it.
    await withHarness(async (h) => {
      const waiting = await h.request();
      const running = await h.request();
      await h.captures.start(h.scope, running);
      await h.captures.endWaiting(h.scope, waiting);
      await h.captures.endWaiting(h.scope, running);
      expect((await h.rowOf(waiting)).state).toBe('ended');
      expect((await h.rowOf(running)).state).toBe('running');
    });
  });
});

describe("the sandbox's routes", () => {
  // Fails if someone wakes research before reporting the refusal: a wake-up
  // that fails would answer 500, the collector's retry would find the
  // request ended, and the refusal would never reach Sentry.
  it('reports a refused document even when waking research fails', async () => {
    await withHarness(
      async (h) => {
        const { app, failures } = await routesApp(h);
        const id = await h.request();
        await h.captures.start(h.scope, id);
        h.publishing.fails = true;
        const response = await app.inject(
          putDocument(id, PAGE_SHA, PAGE, tokenFor(h.scope, id)),
        );
        expect(response.statusCode).toBe(500);
        expect(failures.map(({ name }) => name)).toEqual([
          'CaptureDocumentStorageError',
        ]);
      },
      [],
      (store) => ({
        ...store,
        profileId: store.profileId,
        create: () =>
          Promise.reject(
            new BlobBackendError('create', {
              httpStatus: 403,
              providerCode: 'AccessDenied',
              requestId: 'REQ1',
              extendedRequestId: null,
              networkCode: null,
              sdkErrorName: 'AccessDenied',
            }),
          ),
      }),
    );
  });

  // Fails if someone lets S3's refusal reach the error handler again: the
  // collector sends every 5xx again until the sandbox's time limit, reported
  // each time (prod, 2026-11-22, on the attempts' record: 25 minutes of
  // AccessDenied). A 5xx still throws, so the collector tries again.
  it.each([
    { status: 403, code: 'AccessDenied', answer: 409, ended: true },
    { status: 503, code: 'SlowDown', answer: 500, ended: false },
  ])(
    'answers $answer to a document S3 answered $status $code',
    async ({ status, code, answer, ended }) => {
      await withHarness(
        async (h) => {
          const { app, failures } = await routesApp(h);
          const id = await h.request();
          await h.captures.start(h.scope, id);
          h.published.length = 0;
          const response = await app.inject(
            putDocument(id, PAGE_SHA, PAGE, tokenFor(h.scope, id)),
          );
          expect(response.statusCode).toBe(answer);
          const row = await h.rowOf(id);
          if (ended) {
            expect(row).toMatchObject({
              state: 'ended',
              failure_cause: CAPTURE_STORAGE_REFUSED_CAUSE,
            });
            expect(failures.map(({ name }) => name)).toEqual([
              'CaptureDocumentStorageError',
            ]);
            expect(h.published).toHaveLength(1);
          } else {
            expect(row.state).toBe('running');
            expect(failures).toEqual([]);
          }
        },
        [],
        (store) => ({
          ...store,
          profileId: store.profileId,
          create: () =>
            Promise.reject(
              new BlobBackendError('create', {
                httpStatus: status,
                providerCode: code,
                requestId: 'REQ1',
                extendedRequestId: null,
                networkCode: null,
                sdkErrorName: code,
              }),
            ),
        }),
      );
    },
  );

  it('refuses a token minted for another request before reading the body', async () => {
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const mine = await h.request();
      const theirs = await h.request();
      await h.captures.start(h.scope, theirs);
      const response = await app.inject(
        putDocument(theirs, PAGE_SHA, PAGE, tokenFor(h.scope, mine)),
      );
      expect(response.statusCode).toBe(401);
      expect(await h.store.list(blobKey('brand/captures'))).toEqual([]);
    });
  });

  it('refuses a document whose bytes are not its name, stores nothing and reports it', async () => {
    // Fails if someone stores a document under a name it does not hash to:
    // every workspace reads public documents by that key.
    await withHarness(async (h) => {
      const { app, failures } = await routesApp(h);
      const id = await h.request();
      await h.captures.start(h.scope, id);
      const response = await app.inject(
        putDocument(id, PAGE_SHA, '<html>Mailer pri', tokenFor(h.scope, id)),
      );
      expect(response.statusCode).toBe(400);
      expect(await h.store.list(blobKey('brand/captures'))).toEqual([]);
      expect(failures.map((error) => error.name)).toEqual([
        'CaptureDocumentNameError',
      ]);
    });
  });

  it('writes the same rows as the worker report for the same results', async () => {
    // Fails if someone lets the two report paths drift: research would read
    // a page differently by which machine read it.
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const bySandbox = await h.request();
      await h.captures.start(h.scope, bySandbox);
      const auth = tokenFor(h.scope, bySandbox);
      expect(
        (await app.inject(putDocument(bySandbox, PAGE_SHA, PAGE, auth)))
          .statusCode,
      ).toBe(200);
      const report = await app.inject({
        method: 'POST',
        url: `/internal/brand-captures/${bySandbox}/report`,
        payload: { results: RESULTS },
        headers: { authorization: auth },
      });
      expect(report.json()).toEqual({ kind: 'recorded' });

      const byWorker = await h.request();
      const worker = createReadinessExecutionService({
        capturePath: 'worker',
        database: h.runtime.db,
        publisher: { publish: () => Promise.resolve() },
        endedPublisher: { publish: () => Promise.resolve() },
        capturePublisher: h.publisher,
        now: () => NOW,
      });
      await worker.claim({
        workerId: 'worker-a',
        capacity: 1,
        claimKey: randomUUID(),
      });
      await worker.reportCapture({
        workerId: 'worker-a',
        captureRequestId: byWorker,
        results: RESULTS,
      });

      const rows = await h.runtime.db
        .selectFrom('brand_captures')
        .select(['url', 'final_url', 'sha256', 'fetched_at', 'read_by'])
        .execute();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(rows[1]);
      expect((await h.rowOf(bySandbox)).results).toEqual(
        (await h.rowOf(byWorker)).results,
      );
      const stored = await h.store.inspect({
        storageProfileId: h.store.profileId,
        blobKey: blobKey(`brand/captures/${PAGE_SHA}`),
      });
      expect(stored.state).toBe('available');
    });
  });

  it("answers lost for a report whose token names another workspace's request", async () => {
    // Fails if someone drops the token's scope from the report's lock: a
    // token minted for one workspace would end another's request.
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const id = await h.request();
      await h.captures.start(h.scope, id);
      const other = await insertActiveOrganizationGraph(h.runtime.db);
      const response = await app.inject({
        method: 'POST',
        url: `/internal/brand-captures/${id}/report`,
        payload: { results: RESULTS },
        headers: {
          authorization: tokenFor(
            { orgId: other.organization.id, workspaceId: other.workspace.id },
            id,
          ),
        },
      });
      expect(response.statusCode).toBe(409);
      expect((await h.rowOf(id)).state).toBe('running');
    });
  });

  it('refuses a document for a request that has ended', async () => {
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const id = await h.request();
      await h.captures.start(h.scope, id);
      await h.captures.report(h.scope, id, { results: [] });
      const response = await app.inject(
        putDocument(id, PAGE_SHA, PAGE, tokenFor(h.scope, id)),
      );
      expect(response.statusCode).toBe(409);
    });
  });
});
