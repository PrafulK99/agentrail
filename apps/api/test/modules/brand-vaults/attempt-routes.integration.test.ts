import { createHash } from 'node:crypto';

import {
  BlobBackendError,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import { mintAttemptToken } from '@agentrail/simulation-tokens';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { errorHandlerPlugin } from '../../../src/errors/error-handler.js';
import { attemptInternalRoutes } from '../../../src/modules/brand-vaults/attempts/internal-routes.js';
import type { Telemetry } from '../../../src/observability/reporter.js';
import { requestContextPlugin } from '../../../src/plugins/request-context.js';
import {
  ATTEMPT_TOKEN_SECRET,
  envelope,
  jobReport,
  withHarness,
} from '../../support/brand-attempts.js';

/**
 * The routes an attempt's sandbox calls: the token decides who may call, and
 * a record file is stored byte for byte. The service and store behind them
 * are the real ones, on PostgreSQL and a folder store.
 */

const telemetry: Telemetry = {
  captureException: () => undefined,
  startCheckIn: () => 'check-in',
  checkIn: () => undefined,
  flush: () => Promise.resolve(true),
};

type Harness = Parameters<Parameters<typeof withHarness>[0]>[0];

/** A store whose every create S3 answered with `httpStatus` and `providerCode`. */
const answering =
  (httpStatus: number, providerCode: string) =>
  (store: BlobStore): BlobStore => ({
    ...store,
    profileId: store.profileId,
    create: () =>
      Promise.reject(
        new BlobBackendError('create', {
          httpStatus,
          providerCode,
          requestId: 'REQ1',
          extendedRequestId: null,
          networkCode: null,
          sdkErrorName: providerCode,
        }),
      ),
  });

/** A store whose every read S3 answered 403 AccessDenied. */
const refusingReads = (store: BlobStore): BlobStore => ({
  ...store,
  profileId: store.profileId,
  read: () =>
    Promise.reject(
      new BlobBackendError('get', {
        httpStatus: 403,
        providerCode: 'AccessDenied',
        requestId: 'REQ2',
        extendedRequestId: null,
        networkCode: null,
        sdkErrorName: 'AccessDenied',
      }),
    ),
});

async function routesApp(h: Harness) {
  const failures: Error[] = [];
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry });
  await app.register(attemptInternalRoutes, {
    attempts: h.attempts,
    reportFailure: (error) => failures.push(error),
  });
  return { app, failures };
}

function tokenFor(h: Harness, attemptId: string) {
  return mintAttemptToken({
    secret: ATTEMPT_TOKEN_SECRET,
    attemptId,
    orgId: h.scope.orgId,
    workspaceId: h.scope.workspaceId,
    // Tokens are checked against the real clock.
    expiresAt: new Date(Date.now() + 60 * 60_000),
  });
}

function put(
  attemptId: string,
  name: string,
  body: string,
  headers: Record<string, string>,
) {
  return {
    method: 'PUT' as const,
    url: `/internal/brand-attempts/${attemptId}/record/${name}`,
    payload: body,
    headers: {
      'content-type': 'application/octet-stream',
      'x-argus-sha256': createHash('sha256').update(body).digest('hex'),
      ...headers,
    },
  };
}

async function opened(h: Harness, capabilityKey: string) {
  const outcome = await h.attempts.open(
    h.scope,
    {
      kind: 'job',
      role: 'attemptAgent',
      productKey: 'email',
      capabilityKey,
      surface: 'api',
    },
    'opener-run',
  );
  if (outcome.kind !== 'opened') throw new Error('held');
  await h.attempts.start(h.scope, outcome.attemptId);
  return outcome.attemptId;
}

describe('brand attempt routes', () => {
  it('refuses a token minted for another attempt, and stores nothing for it', async () => {
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const mine = await opened(h, 'send-email');
      const theirs = await opened(h, 'add-domain');
      const response = await app.inject(
        put(theirs, 'stderr.log', 'hello', {
          authorization: `Bearer ${tokenFor(h, mine)}`,
        }),
      );
      expect(response.statusCode).toBe(401);
      expect(await h.store.list(blobKey(`attempts/${theirs}`))).toEqual([]);
    });
  });

  it('stores a file byte for byte whatever its type, once, and refuses other bytes under its name', async () => {
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const attemptId = await opened(h, 'send-email');
      const authorization = `Bearer ${tokenFor(h, attemptId)}`;
      // Claude Code's own session file, sent as JSON: stored as sent, not
      // parsed and re-serialized.
      const session = '{ "b": 1,\n  "a": [ 2 ] }\n';
      const first = await app.inject(
        put(attemptId, 'session/projects/x.json', session, {
          authorization,
          'content-type': 'application/json',
        }),
      );
      expect(first.statusCode).toBe(200);
      const again = await app.inject(
        put(attemptId, 'session/projects/x.json', session, { authorization }),
      );
      expect(again.statusCode).toBe(200);
      const other = await app.inject(
        put(attemptId, 'session/projects/x.json', '{}', { authorization }),
      );
      expect(other.statusCode).toBe(409);

      const chunks: Uint8Array[] = [];
      for await (const chunk of await h.store.read({
        storageProfileId: h.store.profileId,
        blobKey: blobKey(`attempts/${attemptId}/session/projects/x.json`),
      }))
        chunks.push(chunk);
      expect(Buffer.concat(chunks).toString('utf8')).toBe(session);
    });
  });

  it.each(['session/..%2F..%2Fescape.txt', 'notes.txt'])(
    'refuses %s, which is not a part of the record',
    async (name) => {
      await withHarness(async (h) => {
        const { app } = await routesApp(h);
        const attemptId = await opened(h, 'send-email');
        const response = await app.inject(
          put(attemptId, name, 'x', {
            authorization: `Bearer ${tokenFor(h, attemptId)}`,
          }),
        );
        expect(response.statusCode).toBe(400);
      });
    },
  );

  // Fails if someone refuses the usage of an attempt that has already ended
  // (a cancelled, overdue or storage-refused attempt still spent), counts a
  // resent usage twice, or prices an attempt's totals by their summed context: Claude Code's Haiku
  // totals from a captured attempt (jobboard-find-gigs-gate) cross Haiku's
  // 100,000-token tier though no call did, so tier pricing would store about
  // five times its own $0.004736625.
  it("records an ended attempt's spend per model at Claude Code's own cost, once", async () => {
    await withHarness(async (h) => {
      const { app } = await routesApp(h);
      const attemptId = await opened(h, 'send-email');
      await h.attempts.end(h.scope, attemptId, 'The attempt was cancelled.');
      // As Claude Code prints it, trimmed: the Haiku key read 12 in, 1,406
      // out, 83,130 cache read and 25,609 cache write.
      const usage = {
        agentEndedAt: '2026-11-23T10:00:00.000Z',
        modelUsage: {
          'claude-haiku-5-5': {
            inputTokens: 12,
            costUSD: 0.004736625,
            canonicalModel: 'claude-haiku-5-5',
          },
          'claude-opus-5-5': {
            inputTokens: 28,
            costUSD: 0.2165344,
            canonicalModel: 'claude-opus-5-5',
          },
        },
      };
      const costs = [
        { model: 'claude-haiku-5-5', costUsd: 0.004736625 },
        { model: 'claude-opus-5-5', costUsd: 0.2165344 },
      ];
      for (let send = 0; send < 2; send += 1) {
        const response = await app.inject({
          method: 'POST',
          url: `/internal/brand-attempts/${attemptId}/usage`,
          payload: usage,
          headers: { authorization: `Bearer ${tokenFor(h, attemptId)}` },
        });
        expect(response.statusCode).toBe(200);
      }

      const rows = await h.database
        .selectFrom('model_spend')
        .select([
          'feature',
          'source',
          'resource_type',
          'resource_id',
          'provider',
          'model',
          'occurred_at',
          'estimated_usd',
        ])
        .where('org_id', '=', h.scope.orgId)
        .where('workspace_id', '=', h.scope.workspaceId)
        .orderBy('model')
        .execute();
      expect(
        rows.map((row) => ({
          ...row,
          estimated_usd: Number(row.estimated_usd),
        })),
      ).toEqual(
        costs.map(({ model, costUsd }) => ({
          feature: 'brand_discovery',
          source: 'agent',
          resource_type: 'brand_attempt',
          resource_id: attemptId,
          provider: 'anthropic',
          model,
          occurred_at: new Date(usage.agentEndedAt),
          estimated_usd: costUsd,
        })),
      );
    });
  });

  // Fails if someone lets a usage the API cannot read pass unreported: a
  // Claude Code release that renames `costUSD` would otherwise stop every
  // attempt's spend with no one told.
  it("refuses a usage that is not Claude Code's shape, and reports it", async () => {
    await withHarness(async (h) => {
      const { app, failures } = await routesApp(h);
      const attemptId = await opened(h, 'send-email');
      const response = await app.inject({
        method: 'POST',
        url: `/internal/brand-attempts/${attemptId}/usage`,
        payload: {
          agentEndedAt: '2026-11-23T10:00:00.000Z',
          modelUsage: { 'claude-opus-5-5': { costUsd: 0.2165344 } },
        },
        headers: { authorization: `Bearer ${tokenFor(h, attemptId)}` },
      });
      expect(response.statusCode).toBe(400);
      expect(failures.map(({ name }) => name)).toEqual([
        'AttemptUsageShapeError',
      ]);
    });
  });

  // Larder's recovery: its masked report was refused and the row waited
  // out its 25-minute limit. Fails if someone leaves a refused report's
  // attempt open: the recorder sends it once, so nothing else would end it.
  it('refuses a report that is not the kind’s shape, reports it and ends the attempt as ours', async () => {
    await withHarness(async (h) => {
      const { app, failures } = await routesApp(h);
      const attemptId = await opened(h, 'send-email');
      const response = await app.inject({
        method: 'POST',
        url: `/internal/brand-attempts/${attemptId}/report`,
        payload: { ended: { by: 'agent' } },
        headers: { authorization: `Bearer ${tokenFor(h, attemptId)}` },
      });
      expect(response.statusCode).toBe(400);
      expect(failures.map(({ name }) => name)).toEqual([
        'AttemptReportShapeError',
      ]);
      const row = await h.rowOf(attemptId);
      expect(row.ended_at).not.toBeNull();
      expect(row.failure_cause).toBe("The attempt's report was refused.");
    });
  });

  // Prod, 2026-11-22: the API's role could not write `attempts/*`, every
  // upload answered 500, and the recorder sent it again every 2 s until the
  // 25-minute limit. Fails if someone lets a storage refusal fall through to
  // the error handler again.
  it('ends the attempt as ours and answers 409 when storage refuses a file for good', async () => {
    await withHarness(
      async (h) => {
        const { app, failures } = await routesApp(h);
        const attemptId = await opened(h, 'send-email');
        const authorization = `Bearer ${tokenFor(h, attemptId)}`;
        const response = await app.inject(
          put(attemptId, 'stderr.log', 'hello', { authorization }),
        );
        expect(response.statusCode).toBe(409);
        expect(failures.map(({ name }) => name)).toEqual([
          'AttemptRecordStorageError',
        ]);
        const row = await h.rowOf(attemptId);
        expect(row.ended_at).not.toBeNull();
        expect(row.failure_cause).toBe(
          "Storage refused the attempt's record: AccessDenied",
        );
        // The next file finds the attempt ended: reported once.
        const next = await app.inject(
          put(attemptId, 'stream.jsonl', 'x', { authorization }),
        );
        expect(next.statusCode).toBe(409);
        expect(failures).toHaveLength(1);
      },
      { storeAs: answering(403, 'AccessDenied') },
    );
  });

  // Fails if someone ends the attempt on a failure a retry can pass.
  it('keeps the attempt open and answers 500 when storage is only slow', async () => {
    await withHarness(
      async (h) => {
        const { app } = await routesApp(h);
        const attemptId = await opened(h, 'send-email');
        const response = await app.inject(
          put(attemptId, 'stderr.log', 'hello', {
            authorization: `Bearer ${tokenFor(h, attemptId)}`,
          }),
        );
        expect(response.statusCode).toBe(500);
        expect((await h.rowOf(attemptId)).ended_at).toBeNull();
      },
      { storeAs: answering(503, 'SlowDown') },
    );
  });

  // The report check reads the record back: a read storage refuses would
  // fail every copy of the report, which the recorder resends on a 500.
  // Fails if someone lets that refusal reach the error handler again.
  it('ends the attempt as ours and answers 409 when storage refuses the report check’s read', async () => {
    await withHarness(
      async (h) => {
        const { app, failures } = await routesApp(h);
        const attemptId = await h.started();
        const response = await app.inject({
          method: 'POST',
          url: `/internal/brand-attempts/${attemptId}/report`,
          payload: envelope({ agent: jobReport() }),
          headers: { authorization: `Bearer ${tokenFor(h, attemptId)}` },
        });
        expect(response.statusCode).toBe(409);
        expect(failures.map(({ name }) => name)).toEqual([
          'AttemptRecordStorageError',
        ]);
        expect((await h.rowOf(attemptId)).failure_cause).toBe(
          "Storage refused the attempt's record: AccessDenied",
        );
      },
      { storeAs: refusingReads },
    );
  });
});
