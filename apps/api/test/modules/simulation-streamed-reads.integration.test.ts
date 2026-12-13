import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';

import {
  blobIntegrity,
  blobKey,
  blobSha256,
  storageProfileId,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  insertQueuedRun,
  storedRecordParts,
  endedRunFingerprints,
} from '../support/simulation-builders.js';

/**
 * Every route that streams a stored file, through its real route, store and
 * socket.
 *
 * An archive holds the repository's whole history, and an agent's error
 * output and session files have no ceiling either, so any of them can be far
 * larger than a client takes within the ordinary request deadline. The
 * deadline here is shortened so each download outlasts it several times over
 * while it keeps moving.
 */

const NOW = new Date('2026-09-21T10:00:00.000Z');
const PROFILE = 'local';
// Long enough for the reads before the first byte -- the run, its artifact,
// the stored object -- on a slow CI runner: that stretch sends nothing, so
// the inactivity limit covers it too. 200 ms did not, on 4 vCPUs, and
// 1 s did not on a runner busy enough to time out other suites.
const DEADLINE_MS = 2_000;
const SIZE = 64 * 1024 * 1024;

const roots: string[] = [];
// A response that fails after its headers are out throws where nothing
// catches it, and the server treats that as fatal. The client can still
// receive every byte, so only this can see it.
const uncaught: unknown[] = [];
const record = (error: unknown) => uncaught.push(error);
beforeEach(() => {
  uncaught.length = 0;
  process.on('uncaughtException', record);
});
afterEach(async () => {
  process.off('uncaughtException', record);
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
  roots.length = 0;
});

// Each with the file its route serves, as the runner stores it.
const STREAMED = [
  { route: 'workspace', kind: 'workspace', file: 'workspace.tar' },
  { route: 'stderr', kind: 'stderr', file: 'stderr.log' },
  {
    route: 'session-files?path=projects/-workspace/session.jsonl',
    kind: 'session',
    file: 'session/projects/-workspace/session.jsonl',
  },
] as const;

it.each(STREAMED)(
  'streams $file for as long as the download keeps moving',
  (streamed) => streamsWhileMoving(streamed),
);

async function streamsWhileMoving({
  route,
  kind,
  file,
}: (typeof STREAMED)[number]) {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const root = await mkdtemp(join(tmpdir(), 'argus-download-'));
    roots.push(root);
    const store = await createBlobStore({
      backend: 'filesystem',
      profileId: storageProfileId(PROFILE),
      rootDirectory: root,
    });
    const graph = await insertActiveOrganizationGraph(runtime.db, {
      userExternalAuthId: 'external-download-user',
      orgExternalAuthId: 'external-download-org',
    });
    const { run } = await insertQueuedRun(runtime.db, {
      orgId: graph.organization.id,
      workspaceId: graph.workspace.id,
      createdBy: graph.user.id,
    });

    const stored = randomBytes(SIZE);
    const sha256 = createHash('sha256').update(stored).digest('hex');
    const key = `records/${run.id}/exec/${file}`;
    await store.create({
      blobKey: blobKey(key),
      body: Readable.from([new Uint8Array(stored)]),
      integrity: blobIntegrity({
        sha256: blobSha256(sha256),
        byteCount: BigInt(SIZE),
      }),
      mediaType: 'application/octet-stream',
    });
    const execution = await runtime.db
      .insertInto('simulation_executions')
      .values({
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
        run_id: run.id,
        attempt: 1,
        runner_id: 'runner-a/boot-1',
        lease_expires_at: NOW,
        ending: 'finished',
        ending_cause: 'agent exited 0',
        agent_reported_version: '2.1.278 (Claude Code)',
        repository_commit: null,
        record_prefix: `records/${run.id}/exec/`,
        record_parts: storedRecordParts,
        closed_by: 'runner',
        started_at: NOW,
        ended_at: NOW,
        created_at: NOW,
        updated_at: NOW,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await runtime.db
      .updateTable('simulation_runs')
      .set({
        state: 'ended',
        ...endedRunFingerprints,
        ending: 'finished',
        ending_cause: 'agent exited 0',
        ended_at: NOW,
        current_execution_id: execution.id,
      })
      .where('id', '=', run.id)
      .execute();
    await runtime.db
      .insertInto('simulation_artifacts')
      .values({
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
        run_id: run.id,
        execution_id: execution.id,
        kind,
        storage_key: key,
        byte_count: BigInt(SIZE),
        sha256,
      })
      .execute();

    const authTenant: AuthTenantDependencies = {
      accessTokenVerifier: {
        verifyAccessToken: () =>
          Promise.resolve({
            mode: 'direct_user',
            caller: {
              type: 'user',
              externalAuthUserId: graph.user.external_auth_id,
            },
            authority: { externalAuthUserId: graph.user.external_auth_id },
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
            externalAuthSessionId: 'session-download',
            tokenId: 'token-download',
            issuedAt: new Date('2026-09-21T09:00:00.000Z'),
            expiresAt: new Date('2026-09-21T11:00:00.000Z'),
          }),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    };
    const app = await buildApp({
      config: {
        appEnv: 'test',
        host: '127.0.0.1',
        port: 0,
        corsAllowedOrigins: ['http://localhost:3000'],
        database: {
          connectionString: 'postgresql://unused',
          maxConnections: 1,
          connectionTimeoutMs: 1_000,
          idleTimeoutMs: 1_000,
        },
        simulations: {
          timeBudgetSeconds: 1800,
          leaseSeconds: 60,
          maxAttempts: 3,
          runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
          runnerSecret: 'another-secret-long-enough-for-an-hmac-0123',
          testCredentialKey: Buffer.alloc(32, 7),
          gatewayBaseUrl: 'http://gateway.test:3002',
          recordRoot: root,
          recordStorageProfile: PROFILE,
        },
      },
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant,
      ordinaryRouteDeadlineMs: DEADLINE_MS,
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });

    try {
      const started = Date.now();
      const received = await new Promise<{
        status: number;
        body: Buffer;
        complete: boolean;
      }>((resolve, reject) => {
        const request = httpRequest(
          `${origin}/v1/workspaces/${graph.workspace.id}/simulations/${run.id}/${route}`,
          { headers: { authorization: 'Bearer test-access-token' } },
          (response) => {
            const chunks: Buffer[] = [];
            const settle = () => {
              resolve({
                status: response.statusCode ?? 0,
                body: Buffer.concat(chunks),
                complete: response.complete,
              });
            };
            // About 8 MB/s: 64 MB takes ~8 s, several deadlines, and the
            // connection is never quiet for anywhere near one.
            response.on('data', (chunk: Buffer) => {
              chunks.push(chunk);
              response.pause();
              setTimeout(() => response.resume(), chunk.length / 8_192);
            });
            response.on('end', settle);
            response.on('error', settle);
            response.on('aborted', settle);
          },
        );
        request.on('error', reject);
        request.end();
      });

      expect(Date.now() - started).toBeGreaterThan(DEADLINE_MS * 3);
      expect(received.status).toBe(200);
      expect(received.complete).toBe(true);
      expect(received.body.byteLength).toBe(SIZE);
      expect(createHash('sha256').update(received.body).digest('hex')).toBe(
        sha256,
      );
      expect(uncaught).toEqual([]);
    } finally {
      await app.close();
    }
  });
}
