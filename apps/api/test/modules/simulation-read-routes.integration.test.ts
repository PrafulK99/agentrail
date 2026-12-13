import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import {
  blobIntegrity,
  blobKey,
  blobSha256,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { buildApp } from '../../src/app.js';
import { buildSoftDelete } from '../../src/domain/lifecycle-fields.js';
import type { OrganizationAccessContext } from '../../src/access/access-context-service.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import { createSimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import { KIND_VERSIONS } from '../../src/modules/simulation-judging/catalogue.js';
import { findAttemptResults } from '../../src/modules/simulations/results-repository.js';
import { readinessConfig } from '../support/readiness.js';
import { simulationRunResultsSchema } from '@agentrail/contracts';
import { createSimulationRunReadService } from '../../src/modules/simulations/run-read-service.js';
import { renderSession } from '../../src/modules/simulations/session-rendering.js';
import { softDeleteWorkspace } from '../../src/modules/workspaces/repository.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  reportedRecord,
  storedRecordParts,
  endedRunFingerprints,
} from '../support/simulation-builders.js';
import {
  capturedRecordFile,
  insertEndedPromptRun,
} from '../support/simulation-judging-builders.js';
import { createExternalAuthStub } from '../support/external-auth.js';

/**
 * The five read routes at their real boundary, over a real record.
 *
 * The other rendering tests drive the renderer directly, which is right for
 * what they prove. This is everything Fastify and the store own between a
 * request and those rows: which routes exist, what guards them, what a filter
 * does to the counts, and what a run with no record answers.
 *
 * The stream it reads is the same real Claude Code record the renderer tests
 * use, written into a real blob store rather than stubbed -- so the path from
 * an HTTP request to stored bytes to rendered rows is exercised whole.
 */

const NOW = new Date('2026-09-21T10:00:00.000Z');
const PROFILE = 'local';
const RETRY_COMMIT = 'c0ffee'.padEnd(40, '0');

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
  roots.length = 0;
});

async function recordRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-read-routes-'));
  roots.push(root);
  return root;
}

function configFor(root: string): ApiConfig {
  return {
    appEnv: 'test',
    host: '0.0.0.0',
    port: 3001,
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
  };
}

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-read-routes',
    tokenId: 'token-read-routes',
    issuedAt: new Date('2026-09-21T09:00:00.000Z'),
    expiresAt: new Date('2026-09-21T11:00:00.000Z'),
  };
}

/** What a signed-in admin of the graph's organization reads with. */
function contextFor(graph: {
  user: { id: string };
  organization: { id: string; external_auth_id: string | null };
  membership: { id: string };
}): OrganizationAccessContext {
  return {
    principal: {
      mode: 'direct_user',
      caller: { type: 'user', externalAuthUserId: 'external-user' },
      authority: { externalAuthUserId: 'external-user' },
      externalAuthOrgId: graph.organization.external_auth_id ?? '',
      externalAuthSessionId: 'session-read-routes',
      tokenId: 'token-read-routes',
      issuedAt: new Date('2026-09-21T09:00:00.000Z'),
      expiresAt: new Date('2026-09-21T11:00:00.000Z'),
    },
    userId: graph.user.id,
    attribution: {
      caller: { type: 'user', userId: graph.user.id },
      authorityUserId: graph.user.id,
      authenticationMode: 'direct_user',
    },
    orgId: graph.organization.id,
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    membershipId: graph.membership.id,
    role: 'admin',
  };
}

function buildReadApp(input: {
  runtime: DatabaseRuntime;
  root: string;
  currentPrincipal: () => AuthenticatedPrincipal;
  logger?: pino.Logger;
  readiness?: ApiConfig['readiness'];
}) {
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(input.currentPrincipal()),
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  return buildApp({
    config: {
      ...configFor(input.root),
      ...(input.readiness ? { readiness: input.readiness } : {}),
    },
    database: { ...input.runtime, close: () => Promise.resolve() },
    authTenant,
    ...(input.logger ? { logger: input.logger } : {}),
  });
}

/** Every line the app logs, kept in memory rather than written anywhere. */
function inMemoryLogger(): { logger: pino.Logger; lines: string[] } {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push((chunk as Buffer).toString());
      callback();
    },
  });
  return { logger: pino({ level: 'info', base: null }, destination), lines };
}

/** The same real record the renderer tests read: 7 stored lines. */
async function realStream(): Promise<Buffer> {
  return readFile(
    fileURLToPath(
      new URL(
        '../fixtures/simulations/claude-code-stream.jsonl',
        import.meta.url,
      ),
    ),
  );
}

/** A real archive: a run asked for two files and produced exactly those. */
async function realArchive(): Promise<Buffer> {
  return readFile(
    fileURLToPath(
      new URL('../fixtures/simulations/workspace.tar', import.meta.url),
    ),
  );
}

function digestOf(body: Buffer): string {
  return createHash('sha256').update(body).digest('hex');
}

async function storeObject(
  store: BlobStore,
  key: string,
  body: Buffer,
): Promise<void> {
  // A create is accepted only against the digest and byte count of what is
  // written, which is why the runner cannot stream straight into storage and
  // writes to its own disk first.
  await store.create({
    blobKey: blobKey(key),
    body: Readable.from([new Uint8Array(body)]),
    integrity: blobIntegrity({
      sha256: blobSha256(digestOf(body)),
      byteCount: BigInt(body.byteLength),
    }),
    mediaType: 'application/x-ndjson',
  });
}

/**
 * A run that was claimed, executed and reported: the execution row, the two
 * stored objects, and the artifact rows that say they exist. Every row it
 * writes is named and returned.
 */
async function insertReportedRun(
  executor: DatabaseExecutor,
  store: BlobStore,
  input: {
    orgId: string;
    workspaceId: string;
    createdBy: string;
    /** The stored event stream, when not the real record. */
    stream?: Buffer;
  },
) {
  // The stored record is Claude Code's, and a run is read by its own agent's
  // grammar.
  const seeded = await insertQueuedRun(executor, {
    ...input,
    agentName: 'claude-code',
  });
  const run = seeded.run;

  const execution = await executor
    .insertInto('simulation_executions')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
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

  await executor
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

  await executor
    .insertInto('simulation_stages')
    .values(
      (['preparing', 'running', 'finishing'] as const).map((stage, index) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        run_id: run.id,
        execution_id: execution.id,
        stage,
        entered_at: new Date(NOW.getTime() + index * 1000),
      })),
    )
    .execute();

  const stream = input.stream ?? (await realStream());
  const stderr = Buffer.from('a warning the agent wrote\n', 'utf8');
  const workspace = await realArchive();
  const streamKey = `records/${run.id}/exec/stream.jsonl`;
  const stderrKey = `records/${run.id}/exec/stderr.log`;
  const workspaceKey = `records/${run.id}/exec/workspace.tar`;
  await storeObject(store, streamKey, stream);
  await storeObject(store, stderrKey, stderr);
  await storeObject(store, workspaceKey, workspace);

  await executor
    .insertInto('simulation_artifacts')
    .values([
      {
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        run_id: run.id,
        execution_id: execution.id,
        kind: 'stream' as const,
        storage_key: streamKey,
        byte_count: BigInt(stream.byteLength),
        sha256: digestOf(stream),
      },
      {
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        run_id: run.id,
        execution_id: execution.id,
        kind: 'stderr' as const,
        storage_key: stderrKey,
        byte_count: BigInt(stderr.byteLength),
        sha256: digestOf(stderr),
      },
      {
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        run_id: run.id,
        execution_id: execution.id,
        kind: 'workspace' as const,
        storage_key: workspaceKey,
        byte_count: BigInt(workspace.byteLength),
        sha256: digestOf(workspace),
      },
    ])
    .execute();

  return { ...seeded, run, execution, stderr, workspace, workspaceKey };
}

interface LogsBody {
  rows: Array<{ seq: number; kind: string }>;
  counts: {
    kinds: Array<{
      kind: string;
      count: number | null;
      inFocus: boolean;
      unavailable?: string;
    }>;
    focus: number;
    all: number;
  } | null;
  total: number;
  nextSeq: number | null;
  damagedLines?: number[];
  unavailable?: string;
}

describe('reading a run back over HTTP', () => {
  it('answers the header, the logs and the stderr for a real stored record', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });

      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-read-user',
        orgExternalAuthId: 'external-read-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}`;
      const get = (path: string, authorized = true) =>
        app.inject({
          method: 'GET',
          url: path,
          ...(authorized
            ? { headers: { authorization: 'Bearer test-access-token' } }
            : {}),
        });

      // ---- the header -------------------------------------------------
      const header = await get(base);
      expect(header.statusCode).toBe(200);
      const body = header.json<{
        runId: string;
        agent: string;
        agentReportedVersion: string;
        execution: {
          state: string;
          ending: string;
          cause: string;
          stages: Array<{ stage: string }>;
        };
        evidence: { complete: boolean; files: Array<{ kind: string }> };
        evaluation: { state: string };
        usage: { tokensIn: string | null };
      }>();

      expect(body.runId).toBe(seeded.run.id);
      expect(body.agent).toBe(seeded.agent.name);
      // What the agent said about itself, separate from what was requested.
      expect(body.agentReportedVersion).toBe('2.1.278 (Claude Code)');
      // The three states are independent: "ended" never implies "correct",
      // and an absent judgment is a state of its own rather than a silence.
      expect(body.execution.ending).toBe('finished');
      expect(body.execution.cause).toBe('agent exited 0');
      expect(body.evidence.complete).toBe(true);
      expect(body.evaluation.state).toBe('not_available');
      expect(body.execution.stages.map((one) => one.stage)).toEqual([
        'preparing',
        'running',
        'finishing',
      ]);
      expect(body.evidence.files.map((one) => one.kind).sort()).toEqual([
        'stderr',
        'stream',
        'workspace',
      ]);
      // Null, never zero: the gateway reported nothing for this attempt.
      expect(body.usage.tokensIn).toBeNull();

      // ---- the logs, default view -------------------------------------
      const focused = await get(`${base}/logs`);
      expect(focused.statusCode).toBe(200);
      const logs = focused.json<LogsBody>();

      // Only the focused kinds come back without asking for more...
      expect(new Set(logs.rows.map((one) => one.kind))).toEqual(
        new Set(['msg', 'think', 'tools']),
      );
      // ...while the counts describe the WHOLE run, including what is not
      // shown. `usage` and `meta` are absent from the rows and present here.
      const counted = Object.fromEntries(
        logs.counts?.kinds.map((one) => [one.kind, one.count]) ?? [],
      );
      expect(counted).toMatchObject({ usage: 1, meta: 2 });
      expect(logs.counts?.all).toBe(7);
      expect(logs.total).toBe(7);

      // Every kind carries its own count and its own state, so a caller
      // renders the filter row from this alone.
      expect(logs.counts?.kinds.map((one) => one.kind)).toEqual([
        'msg',
        'user',
        'think',
        'tools',
        'web',
        'browser',
        'mcp',
        'cli',
        'pkg',
        'usage',
        'meta',
      ]);
      const pkg = logs.counts?.kinds.find((one) => one.kind === 'pkg');
      expect(pkg?.count).toBeNull();
      expect(pkg?.unavailable).toContain('not derived from command output');

      // ---- filtering changes the rows, never the counts ---------------
      const onlyTools = (
        await get(`${base}/logs?kinds=tools`)
      ).json<LogsBody>();
      expect(onlyTools.rows.every((one) => one.kind === 'tools')).toBe(true);
      expect(onlyTools.rows).toHaveLength(2);
      // The point of a whole-run count: it does not move when a reader
      // filters. Both of these are still the run's totals.
      expect(onlyTools.counts?.all).toBe(logs.counts?.all);
      expect(onlyTools.counts?.focus).toBe(logs.counts?.focus);

      // A name that is not a kind is refused and named, rather than quietly
      // answered with the default rows as if the filter had worked.
      const unknownKind = await get(`${base}/logs?kinds=tools,net`);
      expect(unknownKind.statusCode).toBe(400);
      expect(unknownKind.json<{ message: string }>().message).toContain(
        'Log rows can be filtered only by these kinds',
      );

      // ---- paging by stored position ----------------------------------
      const firstPage = (await get(`${base}/logs?limit=2`)).json<LogsBody>();
      expect(firstPage.rows).toHaveLength(2);
      expect(firstPage.nextSeq).not.toBeNull();
      const rest = (
        await get(`${base}/logs?fromSeq=${String(firstPage.nextSeq)}`)
      ).json<LogsBody>();
      // A page boundary is a stored position, so the next page starts where
      // the first ended and nothing is skipped or repeated.
      expect(rest.rows[0]?.seq).toBe(firstPage.nextSeq);
      expect(firstPage.rows.length + rest.rows.length).toBe(logs.rows.length);

      // ---- stderr, as content -----------------------------------------
      const errors = await get(`${base}/stderr`);
      expect(errors.statusCode).toBe(200);
      expect(errors.headers['content-type']).toContain('text/plain');
      expect(errors.body).toBe('a warning the agent wrote\n');

      // ---- the files the agent left ------------------------------------
      const files = await get(`${base}/files`);
      expect(files.statusCode).toBe(200);
      const changed = files.json<{
        files: Array<{ path: string; status: string; lineCount: number }>;
        fileCount: number;
        linesAdded: number;
        linesRemoved: number | null;
      }>();

      // Exactly what the run produced, which `tar -tvf` on this archive shows.
      expect(changed.files.map((one) => one.path)).toEqual([
        'greet.test.ts',
        'greet.ts',
      ]);
      expect(changed.fileCount).toBe(2);
      // This run named no repository, so the baseline was empty: everything
      // is a file the agent added, and nothing can have been removed.
      expect(changed.files.every((one) => one.status === 'added')).toBe(true);
      expect(changed.linesRemoved).toBe(0);
      expect(changed.linesAdded).toBe(
        changed.files.reduce((total, one) => total + one.lineCount, 0),
      );

      // ---- downloading the archive -------------------------------------
      const download = await get(`${base}/workspace`);
      expect(download.statusCode).toBe(200);
      expect(download.headers['content-type']).toContain('application/x-tar');
      expect(download.headers['content-disposition']).toContain(
        `simulation-${seeded.run.id}-workspace.tar`,
      );
      // The bytes are the bytes: what comes back hashes to what was recorded.
      expect(digestOf(download.rawPayload)).toBe(digestOf(seeded.workspace));
      expect(download.headers['x-argus-sha256']).toBe(
        digestOf(seeded.workspace),
      );

      // ---- what is refused --------------------------------------------
      expect((await get(base, false)).statusCode).toBe(401);
      expect(
        (
          await get(
            `/v1/workspaces/${graph.workspace.id}/simulations/0193f8c2-0000-4000-8000-00000000dead`,
          )
        ).statusCode,
      ).toBe(404);

      await app.close();
    });
  }, 120_000);

  /**
   * A stored line that is not a record used to vanish wherever it was. Only
   * a partial last line -- which a container killed mid-write leaves, with no
   * newline after it -- is tolerated in silence. Any other is reported by its
   * line number, since it has no `seq`, and every readable line still renders.
   */
  it('reports a damaged stored line instead of dropping it, and tolerates a partial last one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-damaged-user',
        orgExternalAuthId: 'external-damaged-org',
      });
      const stream = Buffer.from(
        [
          JSON.stringify({
            seq: 1,
            t: '2026-09-21T10:00:01.000Z',
            event: { type: 'system', subtype: 'init' },
          }),
          // Line 2: cut short, and followed by more of the stream.
          '{"seq":2,"t":"2026-09-21T10:00:02.000Z","event":{"type":"assis',
          // Line 3: valid JSON that is not an envelope at all.
          'null',
          JSON.stringify({
            seq: 3,
            t: '2026-09-21T10:00:03.000Z',
            event: {
              type: 'assistant',
              message: { content: [{ type: 'text', text: 'done' }] },
            },
          }),
          // Line 5: cut short at the very end, with no newline after it.
          '{"seq":4,"t":"2026-09-21T10:00:04.0',
        ].join('\n'),
        'utf8',
      );
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        stream,
      });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const logs = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}/logs?kinds=meta,msg`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(logs.statusCode).toBe(200);
      const body = logs.json<LogsBody>();
      expect(body.rows.map((one) => one.seq)).toEqual([1, 3]);
      expect(body.damagedLines).toEqual([2, 3]);

      await app.close();
    });
  }, 120_000);

  /**
   * A claimed attempt has stored nothing yet: the runner stores its record
   * once, at the end. The claim still writes `evidence_complete = true`,
   * because the column cannot be empty, and that used to read back as a
   * complete record of no files, with every route saying nothing "was stored".
   *
   * A run that never started stays discoverable and says so, rather than
   * being given a fabricated empty transcript. It is not a 404 either --
   * the run exists, and what is missing is the record.
   */
  it('says a running attempt is still running and an unclaimed run has no record, rather than inventing one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-running-user',
        orgExternalAuthId: 'external-running-org',
      });
      const seeded = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      // The real claim, so the row is exactly what a live attempt has.
      const execution = createSimulationExecutionService({
        // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => NOW,
      });
      const claimed = await execution.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(claimed.map((one) => one.runId)).toEqual([seeded.run.id]);
      // The runner says where the attempt is, as it does the moment it enters
      // a stage, long before it reports.
      await execution.heartbeat({
        runnerId: 'runner-a/boot-1',
        executionId: claimed[0]?.executionId ?? '',
        stage: 'preparing',
        enteredAt: '2026-09-21T10:00:01.000Z',
      });
      // Inserted after the claim, so it stays queued: no agent has run for it.
      const unclaimed = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}`;
      const headers = { authorization: 'Bearer test-access-token' };

      const header = await app.inject({ method: 'GET', url: base, headers });
      expect(header.statusCode).toBe(200);
      const body = header.json<{
        execution: {
          state: string;
          stages: Array<{ stage: string; enteredAt: string }>;
        };
        evidence: unknown;
      }>();
      expect(body.execution.state).toBe('running');
      // How far it has got, while it goes.
      expect(body.execution.stages).toEqual([
        { stage: 'preparing', enteredAt: '2026-09-21T10:00:01.000Z' },
      ]);
      // Not `{ complete: true, files: [] }`: nothing has been found yet.
      expect(body.evidence).toBeNull();

      for (const [path, status, field] of [
        ['/logs', 200, 'unavailable'],
        ['/stderr', 200, 'unavailable'],
        ['/files', 200, 'unavailable'],
        ['/workspace', 404, 'message'],
      ] as const) {
        const answer = await app.inject({
          method: 'GET',
          url: `${base}${path}`,
          headers,
        });
        const said =
          answer.body.length > 0
            ? answer.json<Record<string, unknown>>()[field]
            : undefined;
        expect(
          { path, status: answer.statusCode, said },
          `${path} must say the attempt is still running`,
        ).toEqual({
          path,
          status,
          said: expect.stringContaining('still running') as string,
        });
      }

      // The unclaimed run's header reads: a queued run is a readable run.
      const unclaimedBase = `/v1/workspaces/${graph.workspace.id}/simulations/${unclaimed.run.id}`;
      const unclaimedHeader = await app.inject({
        method: 'GET',
        url: unclaimedBase,
        headers,
      });
      expect(unclaimedHeader.statusCode).toBe(200);
      expect(
        unclaimedHeader.json<{ execution: { state: string } }>().execution
          .state,
      ).toBe('queued');

      const unclaimedLogs = await app.inject({
        method: 'GET',
        url: `${unclaimedBase}/logs`,
        headers,
      });
      expect(unclaimedLogs.statusCode).toBe(200);
      const logs = unclaimedLogs.json<LogsBody>();
      expect(logs.rows).toEqual([]);
      expect(logs.counts).toBeNull();
      expect(logs.unavailable).toContain('No agent has started this run yet');

      await app.close();
    });
  }, 120_000);

  /**
   * A running attempt's log, read while it runs. The runner writes one file per
   * minute of output, again each time the minute grows, named by the lines it
   * holds; the route reads the newest file of each minute from the one holding
   * `fromSeq` on, and builds rows exactly as `/logs` does from a stored record.
   * Once the run has ended there is nothing live to read: its log is `/logs`.
   */
  it("reads a running attempt's log from the newest file of each minute, until it ends", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-live-user',
        orgExternalAuthId: 'external-live-org',
      });
      const seeded = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        agentName: 'claude-code',
      });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const headers = { authorization: 'Bearer test-access-token' };
      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}/logs/live`;
      type LiveBody = {
        status: string;
        attempt: number | null;
        rows: Array<{ seq: number; kind: string; content: unknown[] }>;
        nextSeq: number | null;
      };
      const live = async (query = '') => {
        const answer = await app.inject({
          method: 'GET',
          url: `${base}${query}`,
          headers,
        });
        expect(answer.statusCode).toBe(200);
        return answer.json<LiveBody>();
      };

      // Waiting for a runner: nothing to read yet.
      expect(await live()).toEqual({
        status: 'waiting',
        attempt: null,
        rows: [],
        nextSeq: null,
      });

      const execution = createSimulationExecutionService({
        // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => NOW,
      });
      const [assignment] = await execution.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      // The real record's lines -- seq 1, 2, 3, 4, 7, 9, 71 -- as the runner
      // leaves them: minute one written twice as it grew, minute two twice.
      // The call at seq 3 is answered at seq 4, in the next minute's file.
      const lines = (await realStream()).toString('utf8').trimEnd().split('\n');
      const text = (from: number, to: number) =>
        Buffer.from(`${lines.slice(from, to).join('\n')}\n`);
      for (const [name, from, to] of [
        ['000000001-000000002.jsonl', 0, 2],
        ['000000001-000000003.jsonl', 0, 3],
        ['000000004-000000007.jsonl', 3, 5],
        ['000000004-000000071.jsonl', 3, 7],
      ] as const) {
        await storeObject(
          store,
          `${assignment.livePrefix}${name}`,
          text(from, to),
        );
      }

      // Every kind, so the rows can be held against the whole record.
      const everyKind = '&kinds=msg,user,think,tools,web,usage,meta';
      const whole = await live(`?fromSeq=0${everyKind}`);
      expect(whole.status).toBe('running');
      expect(whole.attempt).toBe(1);
      expect(whole.nextSeq).toBeNull();
      expect(whole.rows).toEqual(
        renderSession(
          lines.map((line) => {
            const parsed = JSON.parse(line) as {
              seq: number;
              t: string;
              event: unknown;
            };
            return { seq: parsed.seq, at: parsed.t, event: parsed.event };
          }),
          'claude-code',
        ),
      );
      // The call at seq 3 and its output at seq 4, a minute's file apart,
      // still carry the one call id that pairs them.
      const callIdAt = (seq: number) =>
        (
          whole.rows.find((row) => row.seq === seq)?.content as
            Array<{ type: string; callId?: string }> | undefined
        )?.find((entry) => entry.callId !== undefined);
      expect(callIdAt(3)).toMatchObject({ type: 'call' });
      expect(callIdAt(4)).toMatchObject({
        type: 'output',
        callId: callIdAt(3)?.callId,
      });

      // Only what came from `fromSeq` on.
      const later = await live(`?fromSeq=7${everyKind}`);
      expect(later.rows.map((row) => row.seq)).toEqual(
        whole.rows.map((row) => row.seq).filter((seq) => seq >= 7),
      );

      // A web fetch whose result opens the next minute, read by a reader that
      // already has the call: the result is still a `web` row, as /logs will
      // say, though its call is in a file before the one holding `fromSeq`.
      const envelope = (seq: number, event: unknown) =>
        Buffer.from(
          `${JSON.stringify({ seq, t: '2026-09-21T10:05:00.000Z', event })}\n`,
        );
      await storeObject(
        store,
        `${assignment.livePrefix}000000072-000000072.jsonl`,
        envelope(72, {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_web',
                name: 'WebFetch',
                input: { url: 'https://example.com/docs', prompt: 'read it' },
              },
            ],
          },
        }),
      );
      await storeObject(
        store,
        `${assignment.livePrefix}000000073-000000073.jsonl`,
        envelope(73, {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_web',
                content: 'the page',
              },
            ],
          },
        }),
      );
      const fetched = await live('?fromSeq=73&kinds=web');
      expect(fetched.rows.map((row) => [row.seq, row.kind])).toEqual([
        [73, 'web'],
      ]);

      // Ended: its log is the record's now, and nothing is live.
      await execution.report({
        runnerId: 'runner-a/boot-1',
        executionId: assignment.executionId,
        ending: 'finished',
        endingCause: 'agent exited 0',
        endedAt: NOW.toISOString(),
        stages: [],
        artifacts: [],
        ...reportedRecord,
      });
      expect(await live()).toEqual({
        status: 'finished',
        attempt: 1,
        rows: [],
        nextSeq: null,
      });

      await app.close();
    });
  }, 120_000);

  /**
   * The runner removes the live files the moment its ending is accepted, so a
   * reader can list them while the run is going and find them gone a moment
   * later. That is a run that has just ended -- not a failure.
   */
  it('answers a live log whose files went with the ending as ended', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const real = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-gone-user',
        orgExternalAuthId: 'external-gone-org',
      });
      const seeded = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        agentName: 'claude-code',
      });
      const execution = createSimulationExecutionService({
        // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => NOW,
      });
      const [assignment] = await execution.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      await storeObject(
        real,
        `${assignment.livePrefix}000000001-000000001.jsonl`,
        (await realStream()).subarray(
          0,
          (await realStream()).indexOf('\n') + 1,
        ),
      );

      // Between the list and the read, the ending is accepted and the runner
      // removes the files, as it does on S3.
      const store: BlobStore = {
        ...real,
        list: async (folder, options) => {
          const keys = await real.list(folder, options);
          await execution.report({
            runnerId: 'runner-a/boot-1',
            executionId: assignment.executionId,
            ending: 'finished',
            endingCause: 'agent exited 0',
            endedAt: NOW.toISOString(),
            stages: [],
            artifacts: [],
            ...reportedRecord,
          });
          await rm(join(root, 'objects', 'live'), {
            recursive: true,
            force: true,
          });
          return keys;
        },
      };
      const read = createSimulationRunReadService({
        database: runtime.db,
        store,
        storageProfile: PROFILE,
      });

      await expect(
        read.liveLog(
          {
            ...contextFor(graph),
            workspaceId: graph.workspace.id,
            runId: seeded.run.id,
          },
          { limit: 100 },
        ),
      ).resolves.toEqual({
        kind: 'read',
        value: { status: 'finished', attempt: 1, rows: [], nextSeq: null },
      });
    });
  }, 120_000);

  /**
   * A running run has a file per minute of output, so the set grows with the
   * run; every one is read on each poll. They are read a few at a time, never
   * all at once.
   */
  it("reads a long run's live files a few at a time", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const real = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-long-user',
        orgExternalAuthId: 'external-long-org',
      });
      const seeded = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        agentName: 'claude-code',
      });
      const [assignment] = await createSimulationExecutionService({
        // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => NOW,
      }).claim({ runnerId: 'runner-a/boot-1', capacity: 1 });
      if (!assignment) throw new Error('expected a claim');
      // Ten minutes of output, one line each.
      for (let seq = 1; seq <= 10; seq += 1) {
        const name = String(seq).padStart(9, '0');
        await storeObject(
          real,
          `${assignment.livePrefix}${name}-${name}.jsonl`,
          Buffer.from(
            `${JSON.stringify({ seq, t: NOW.toISOString(), event: { type: 'system' } })}\n`,
          ),
        );
      }

      let reading = 0;
      let most = 0;
      const store: BlobStore = {
        ...real,
        read: async (locator, options) => {
          reading += 1;
          most = Math.max(most, reading);
          // Long enough for every read started together to overlap.
          await new Promise((resolve) => setTimeout(resolve, 20));
          try {
            return await real.read(locator, options);
          } finally {
            reading -= 1;
          }
        },
      };
      const read = createSimulationRunReadService({
        database: runtime.db,
        store,
        storageProfile: PROFILE,
      });

      const answer = await read.liveLog(
        {
          ...contextFor(graph),
          workspaceId: graph.workspace.id,
          runId: seeded.run.id,
        },
        { limit: 100, kinds: ['meta'] },
      );
      expect(
        answer.kind === 'read' ? answer.value.rows.map((row) => row.seq) : [],
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(most).toBe(4);
    });
  }, 120_000);

  /**
   * A row says a file exists and storage says it does not.
   *
   * Found by accident and worth keeping: a developer machine cleaned `/tmp`
   * and every stored record went with it, leaving rows pointing at nothing.
   * The service is working and the evidence is gone, so it says which --
   * a 500 would tell an operator the opposite.
   */
  it('says the evidence is gone rather than failing, when an object is missing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-gone-user',
        orgExternalAuthId: 'external-gone-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      // Everything the store wrote, removed underneath the rows that name it.
      await rm(join(root, 'objects'), { recursive: true, force: true });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}`;
      const headers = { authorization: 'Bearer test-access-token' };

      // Each says so in its own shape: a field beside the empty body, or, for
      // a download with nothing to send, the 404's message.
      for (const [path, status, field] of [
        ['/logs', 200, 'unavailable'],
        ['/stderr', 200, 'unavailable'],
        ['/files', 200, 'unavailable'],
        ['/workspace', 404, 'message'],
      ] as const) {
        const answer = await app.inject({
          method: 'GET',
          url: `${base}${path}`,
          headers,
        });
        const said =
          answer.body.length > 0
            ? answer.json<Record<string, unknown>>()[field]
            : undefined;
        // A customer reads this sentence: it never names the storage key the
        // file was kept under.
        expect(
          { path, status: answer.statusCode, said },
          `${path} must say the object is gone, and must not 500`,
        ).toEqual({
          path,
          status,
          said: expect.stringMatching(
            /^A file this attempt stored is no longer available[^/]*\.$/,
          ) as string,
        });
      }

      // With no archive nothing was counted, so no count is claimed: zero
      // added lines would be a count nobody made.
      const files = await app.inject({
        method: 'GET',
        url: `${base}/files`,
        headers,
      });
      expect(files.json<{ linesAdded: number | null }>().linesAdded).toBeNull();

      // The header still reads: the rows are intact, and they still say what
      // the run stored and how big it was.
      const header = await app.inject({ method: 'GET', url: base, headers });
      expect(header.statusCode).toBe(200);
      expect(
        header.json<{ evidence: { files: unknown[] } }>().evidence.files,
      ).toHaveLength(3);

      await app.close();
    });
  }, 120_000);

  /**
   * A record root this process cannot use -- here a relative path, which the
   * store refuses as it refuses a folder another user owns -- used to stop
   * the whole API from starting without naming the setting. It is an error
   * that names it (logged and reported: `simulation-record-store.test.ts`),
   * and the routes that need a stored file say the records are unavailable:
   * the record may be whole, and this process cannot see it.
   */
  it('starts without a usable record root, names it, and says the records are unavailable', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: await recordRoot(),
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-unusable-root-user',
        orgExternalAuthId: 'external-unusable-root-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      const { logger, lines } = inMemoryLogger();
      const app = await buildReadApp({
        runtime,
        root: 'a-relative-record-root',
        logger,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      expect(
        lines.some(
          (line) =>
            line.includes('Simulation records unavailable') &&
            line.includes('SIMULATION_RECORD_ROOT'),
        ),
      ).toBe(true);

      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}`;
      const headers = { authorization: 'Bearer test-access-token' };

      // The rows need no store.
      const header = await app.inject({ method: 'GET', url: base, headers });
      expect(header.statusCode).toBe(200);

      for (const path of ['/logs', '/stderr', '/files', '/workspace']) {
        const answer = await app.inject({
          method: 'GET',
          url: `${base}${path}`,
          headers,
        });
        expect({
          path,
          status: answer.statusCode,
          code: answer.json<{ code: string }>().code,
        }).toEqual({
          path,
          status: 503,
          code: 'SIMULATION_RECORDS_UNAVAILABLE',
        });
      }

      await app.close();
    });
  }, 120_000);

  /**
   * A deleted workspace is unavailable to its members, and so is every run in
   * it. Before this, all five routes still answered 200 after a real soft
   * delete -- the prompt text and the archive included.
   */
  it('answers 404 on every route once the run workspace is deleted', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-deleted-user',
        orgExternalAuthId: 'external-deleted-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}`;
      const paths = [
        '',
        '/logs',
        '/logs/live',
        '/stderr',
        '/files',
        '/workspace',
      ];
      const answers = async () => {
        const statuses: Array<{ path: string; status: number }> = [];
        for (const path of paths) {
          const answer = await app.inject({
            method: 'GET',
            url: `${base}${path}`,
            headers: { authorization: 'Bearer test-access-token' },
          });
          statuses.push({ path, status: answer.statusCode });
        }
        return statuses;
      };

      // Readable while the workspace is live, so the 404s below are the delete.
      expect(await answers()).toEqual(
        paths.map((path) => ({ path, status: 200 })),
      );

      await softDeleteWorkspace(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        fields: buildSoftDelete({ deletedBy: graph.user.id, now: NOW }),
      });

      expect(await answers()).toEqual(
        paths.map((path) => ({ path, status: 404 })),
      );

      await app.close();
    });
  }, 120_000);

  it('reads an earlier attempt by its number, and a stored session file only by its reported path', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-attempts-user',
        orgExternalAuthId: 'external-attempts-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      // A retry: attempt 2 is now current, with a one-line stream and one
      // session file, while attempt 1 keeps its own seven-line record.
      const prefix = `records/${seeded.run.id}/retry/`;
      const secondAttempt = await runtime.db
        .insertInto('simulation_executions')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          run_id: seeded.run.id,
          attempt: 2,
          runner_id: 'runner-a/boot-2',
          lease_expires_at: NOW,
          ending: 'finished',
          ending_cause: 'agent exited 0',
          repository_commit: RETRY_COMMIT,
          record_prefix: prefix,
          record_parts: storedRecordParts,
          closed_by: 'runner',
          started_at: NOW,
          ended_at: NOW,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('simulation_runs')
        .set({ current_execution_id: secondAttempt.id })
        .where('id', '=', seeded.run.id)
        .execute();
      const [firstLine] = (await realStream()).toString('utf8').split('\n');
      const stream = Buffer.from(`${firstLine}\n`, 'utf8');
      const toolResult = Buffer.from('the full tool output\n', 'utf8');
      const sessionPath = 'projects/-workspace/s1/tool-results/t1.txt';
      await storeObject(store, `${prefix}stream.jsonl`, stream);
      await storeObject(store, `${prefix}session/${sessionPath}`, toolResult);
      const screenshot = Buffer.from('\x89PNG one screenshot', 'latin1');
      await storeObject(
        store,
        `${prefix}browser/screenshots/1.png`,
        screenshot,
      );
      // As the browser image writes them: `date` ends the start time with a
      // newline.
      const video = Buffer.from('mp4 bytes', 'latin1');
      const videoStarted = Buffer.from('2026-11-23T10:00:00.123Z\n', 'utf8');
      await storeObject(store, `${prefix}browser/video.mp4`, video);
      await storeObject(
        store,
        `${prefix}browser/video-started.txt`,
        videoStarted,
      );
      await runtime.db
        .insertInto('simulation_artifacts')
        .values(
          [
            { kind: 'stream' as const, key: 'stream.jsonl', body: stream },
            {
              kind: 'session' as const,
              key: `session/${sessionPath}`,
              body: toolResult,
            },
            {
              kind: 'browser' as const,
              key: 'browser/screenshots/1.png',
              body: screenshot,
            },
            { kind: 'browser' as const, key: 'browser/video.mp4', body: video },
            {
              kind: 'browser' as const,
              key: 'browser/video-started.txt',
              body: videoStarted,
            },
          ].map((one) => ({
            org_id: graph.organization.id,
            workspace_id: graph.workspace.id,
            run_id: seeded.run.id,
            execution_id: secondAttempt.id,
            kind: one.kind,
            storage_key: `${prefix}${one.key}`,
            byte_count: BigInt(one.body.byteLength),
            sha256: digestOf(one.body),
          })),
        )
        .execute();

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}`;
      const get = (path: string) =>
        app.inject({
          method: 'GET',
          url: `${base}${path}`,
          headers: { authorization: 'Bearer test-access-token' },
        });

      const attempts = await get('/attempts');
      expect(attempts.statusCode, attempts.body).toBe(200);
      // Each attempt names the commit it started from, so an earlier
      // one is never shown with a retry's commit.
      expect(
        attempts
          .json<{
            attempts: { attempt: number; repositoryCommit: string | null }[];
          }>()
          .attempts.map((one) => [one.attempt, one.repositoryCommit]),
      ).toEqual([
        [1, null],
        [2, RETRY_COMMIT],
      ]);

      // Without a number the current attempt is read; with one, that attempt.
      expect((await get('/logs')).json<LogsBody>().total).toBe(1);
      expect((await get('/logs?attempt=1')).json<LogsBody>().total).toBe(7);
      expect((await get('/logs?attempt=3')).statusCode).toBe(404);

      const stored = await get(
        `/session-files?path=${encodeURIComponent(sessionPath)}`,
      );
      expect(stored.statusCode, stored.body).toBe(200);
      expect(stored.body).toBe('the full tool output\n');

      // Attempt 1 stored no such file, and a path is never a storage key of
      // its own: stepping out of `session/` names nothing.
      for (const query of [
        `path=${encodeURIComponent(sessionPath)}&attempt=1`,
        `path=${encodeURIComponent('../stream.jsonl')}`,
      ]) {
        const missing = await get(`/session-files?${query}`);
        expect(missing.statusCode, missing.body).toBe(200);
        expect(missing.json<{ unavailable: string }>().unavailable).toMatch(
          /stored no session file/,
        );
      }

      // Fails if someone parses the start time as stored: its newline would
      // make the whole browser part read as damaged.
      const journey = await get('/journey');
      expect(journey.statusCode, journey.body).toBe(200);
      const { browser } = journey.json<{
        browser: { video?: boolean; videoStartSeconds?: number | null };
      }>();
      expect(browser).toMatchObject({ video: true });
      expect(typeof browser.videoStartSeconds).toBe('number');

      // A browser file the same way: served whole, with its type.
      const frame = await get('/browser-files?path=screenshots/1.png');
      expect(frame.statusCode, frame.body).toBe(200);
      expect(frame.headers['content-type']).toBe('image/png');
      expect(frame.rawPayload.equals(screenshot)).toBe(true);
      // Fails if someone builds the storage key from the path: stepping out
      // of `browser/`, or asking another attempt for this one's screenshot,
      // names no file.
      for (const query of [
        `path=${encodeURIComponent('../stream.jsonl')}`,
        `path=${encodeURIComponent(`../session/${sessionPath}`)}`,
        'path=screenshots/1.png&attempt=1',
      ]) {
        const missing = await get(`/browser-files?${query}`);
        expect(missing.statusCode, missing.body).toBe(404);
        expect(missing.json<{ message: string }>().message).toMatch(
          /recorded no such file/,
        );
      }

      await app.close();
    });
  }, 120_000);

  it('serves the stored patch per file, and says when an attempt stored none', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-diff-user',
        orgExternalAuthId: 'external-diff-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const diff = () =>
        app.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}/diff`,
          headers: { authorization: 'Bearer test-access-token' },
        });

      const none = await diff();
      expect(none.statusCode, none.body).toBe(200);
      expect(none.json()).toEqual({
        files: [],
        unavailable:
          'The changes this attempt made were not stored, so there are none to show. Run the prompt again to record them.',
      });

      const patch = await readFile(
        fileURLToPath(
          new URL('../fixtures/simulations/changes.diff', import.meta.url),
        ),
      );
      const key = `records/${seeded.run.id}/exec/changes.diff`;
      await storeObject(store, key, patch);
      await runtime.db
        .insertInto('simulation_artifacts')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          run_id: seeded.run.id,
          execution_id: seeded.execution.id,
          kind: 'diff',
          storage_key: key,
          byte_count: BigInt(patch.byteLength),
          sha256: digestOf(patch),
        })
        .execute();

      const served = await diff();
      expect(served.statusCode, served.body).toBe(200);
      const files = served.json<{
        files: Array<{ path: string; status: string }>;
      }>().files;
      expect(files.map((file) => `${file.status} ${file.path}`)).toEqual([
        'added café.txt',
        'added has space.txt',
        'modified kept.txt',
        'added logo.png',
        'renamed new-name.txt',
        'deleted removed.txt',
        'modified run.bash',
      ]);

      // Each file's part is read on its own, and together they are the patch.
      const fileOf = (path: string) =>
        app.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}/diff/file?path=${encodeURIComponent(path)}`,
          headers: { authorization: 'Bearer test-access-token' },
        });
      const parts = await Promise.all(files.map((file) => fileOf(file.path)));
      for (const part of parts) {
        expect(part.statusCode, part.body).toBe(200);
        expect(part.headers['content-type']).toMatch(/^text\/plain/);
      }
      expect(parts.map((part) => part.body).join('')).toBe(
        patch.toString('utf8'),
      );

      const untouched = await fileOf('never-changed.txt');
      expect(untouched.statusCode, untouched.body).toBe(200);
      expect(untouched.json()).toEqual({
        unavailable: "this attempt's patch does not change never-changed.txt",
      });

      await app.close();
    });
  }, 120_000);

  it('serves the stored network record a page at a time, and says when an attempt recorded none', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-network-user',
        orgExternalAuthId: 'external-network-org',
      });
      const seeded = await insertReportedRun(runtime.db, store, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const network = (query = '') =>
        app.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/simulations/${seeded.run.id}/network${query}`,
          headers: { authorization: 'Bearer test-access-token' },
        });

      // An attempt from before runs recorded their network has no record,
      // and says so: an empty list would say the agent connected to nothing.
      const none = await network();
      expect(none.statusCode, none.body).toBe(200);
      expect(none.json()).toEqual({
        rows: [],
        total: 0,
        nextSeq: null,
        unavailable:
          "This attempt's network was not recorded: it ran before runs recorded their network, or stopped before recording began.",
      });

      const record = await readFile(
        fileURLToPath(
          new URL('../fixtures/simulations/network.jsonl', import.meta.url),
        ),
      );
      const key = `records/${seeded.run.id}/exec/network.jsonl`;
      await storeObject(store, key, record);
      await runtime.db
        .insertInto('simulation_artifacts')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          run_id: seeded.run.id,
          execution_id: seeded.execution.id,
          kind: 'network',
          storage_key: key,
          byte_count: BigInt(record.byteLength),
          sha256: digestOf(record),
        })
        .execute();

      // The proxy's first line says it was listening, and name lookups name
      // our infrastructure: neither is a row.
      const first = await network('?limit=4');
      expect(first.statusCode, first.body).toBe(200);
      const page = first.json<{
        rows: Array<Record<string, unknown>>;
        total: number;
        nextSeq: number | null;
        recorded: string;
        damagedLines: number[];
      }>();
      expect(page.total).toBe(7);
      expect(page.damagedLines).toEqual([]);
      expect(page.rows.map((row) => row.seq)).toEqual([2, 5, 8, 15]);
      // A seed, sent by the setup before the agent started.
      expect(page.rows[0]).toEqual({
        seq: 2,
        at: '2026-11-05T03:52:13.405Z',
        phase: 'setup',
        startedAt: '2026-11-05T03:52:13.380Z',
        type: 'exchange',
        method: 'GET',
        url: 'https://mailer.test/robots.txt',
        status: 200,
        ms: 23,
        sent: 0,
        received: 145,
        decrypted: true,
        keyPlaced: false,
      });
      expect(page.nextSeq).toBe(18);

      // The next page starts where the last said, by the record's own seq.
      const rest = (await network(`?fromSeq=${String(page.nextSeq)}`)).json<{
        rows: Array<Record<string, unknown>>;
        nextSeq: number | null;
      }>();
      expect(rest.rows.map((row) => row.seq)).toEqual([18, 19, 22]);
      expect(rest.nextSeq).toBeNull();
      const bySeq = (seq: number) =>
        [...page.rows, ...rest.rows].find((row) => row.seq === seq);
      // The agent's call with the test key's placeholder, swapped in.
      expect(bySeq(8)).toMatchObject({
        phase: 'agent',
        type: 'exchange',
        method: 'GET',
        url: 'https://api.mailer.test/domains',
        status: 400,
        received: 75,
        keyPlaced: true,
      });
      expect(bySeq(15)).toEqual({
        seq: 15,
        at: '2026-11-05T03:52:15.082Z',
        phase: 'agent',
        startedAt: '2026-11-05T03:52:15.046Z',
        type: 'tls_refused',
        serverName: 'dbcloud.example',
        why: "The client does not trust the proxy's certificate for dbcloud.example (tlsv1 alert unknown ca)",
      });
      expect(bySeq(18)).toMatchObject({
        type: 'passthrough',
        serverName: 'dbcloud.example',
        why: 'An earlier connection to the same server refused the run’s certificate, so this one was passed through unread.',
      });
      expect(bySeq(19)).toEqual({
        seq: 19,
        at: '2026-11-05T03:52:15.108Z',
        phase: 'agent',
        startedAt: '2026-11-05T03:52:14.812Z',
        type: 'tcp',
        port: 22,
        sent: 23,
        received: 842,
      });
      // Fails if a row sends an IP address again: connections say only their
      // port.
      expect(JSON.stringify([...page.rows, ...rest.rows])).not.toMatch(
        /\b\d{1,3}(\.\d{1,3}){3}\b/,
      );
      // The state read, after the agent.
      expect(bySeq(22)).toMatchObject({
        phase: 'after',
        type: 'exchange',
        url: 'https://api.mailer.test/emails',
        keyPlaced: true,
      });

      await app.close();
    });
  }, 120_000);

  it("answers a run's journey from its stored record and session file", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const mine = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-journey-user',
        orgExternalAuthId: 'external-journey-org',
      });
      const theirs = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-journey-other-user',
        orgExternalAuthId: 'external-journey-other-org',
      });
      const scope = {
        orgId: mine.organization.id,
        workspaceId: mine.workspace.id,
        createdBy: mine.user.id,
      };
      // The captured Codex run, with its session file and network record
      // stored beside its stream as the runner stores them.
      const recorded = await insertEndedPromptRun(runtime.db, {
        ...scope,
        record: 'p4-codex',
        store,
      });
      for (const [kind, file, key] of [
        [
          'session',
          'rollout.jsonl',
          'session/rollout-2026-10-06T18-18-44.jsonl',
        ],
        ['network', 'network.jsonl', 'network.jsonl'],
      ] as const) {
        const body = capturedRecordFile('p4-codex', file);
        const storageKey = `records/${recorded.run.id}/${recorded.executionId}/${key}`;
        await storeObject(store, storageKey, body);
        await runtime.db
          .insertInto('simulation_artifacts')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: recorded.run.id,
            execution_id: recorded.executionId,
            kind,
            storage_key: storageKey,
            byte_count: BigInt(body.byteLength),
            sha256: digestOf(body),
          })
          .execute();
      }
      // A run of another organization's workspace.
      const theirRun = await insertEndedPromptRun(runtime.db, {
        orgId: theirs.organization.id,
        workspaceId: theirs.workspace.id,
        createdBy: theirs.user.id,
        record: 'p4-codex',
        store,
      });
      // A run whose attempt is still going: claimed, never reported.
      const running = await insertQueuedRun(runtime.db, scope);
      const claimed = await createSimulationExecutionService({
        // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => NOW,
      }).claim({ runnerId: 'runner-a/boot-1', capacity: 1 });
      expect(claimed.map((one) => one.runId)).toEqual([running.run.id]);

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: mine.user.external_auth_id,
            externalAuthOrgId: mine.organization.external_auth_id ?? '',
          }),
      });
      const journey = (runId: string) =>
        app.inject({
          method: 'GET',
          url: `/v1/workspaces/${mine.workspace.id}/simulations/${runId}/journey`,
          headers: { authorization: 'Bearer test-access-token' },
        });

      const read = await journey(recorded.run.id);
      expect(read.statusCode, read.body).toBe(200);
      const body = read.json<{
        attempt: number;
        networkRecorded: string | null;
        stages: {
          stage: string;
          state: string;
          entries: { steps: { seq: number; web: { url?: string } | null }[] }[];
        }[];
      }>();
      expect(body.attempt).toBe(1);
      const steps = body.stages.flatMap((view) =>
        view.entries.flatMap((entry) =>
          entry.steps.map((step) => ({ ...step, stage: view.stage })),
        ),
      );
      // The session file's three pages for the one open the stream shows.
      expect(
        steps.filter((step) => step.seq === 16).map((step) => step.web?.url),
      ).toEqual([
        'https://mailer.test/docs/api-reference/emails/send-email',
        'https://mailer.test/docs/dashboard/emails/idempotency-keys',
        'https://mailer.test/docs/dashboard/domains/introduction',
      ]);
      // Another organization's run answers as one that does not exist.
      const borrowed = await journey(theirRun.run.id);
      expect(borrowed.statusCode).toBe(404);
      expect(borrowed.json()).toMatchObject({
        message:
          'This run, or the attempt you asked for, does not exist or you do not have access to it.',
      });

      // A running attempt has no journey yet, and says when it will.
      const going = await journey(running.run.id);
      expect(going.statusCode, going.body).toBe(200);
      expect(going.json()).toEqual({
        unavailable:
          'This attempt is still running, so nothing it records is stored yet. Check again when it finishes.',
      });

      await app.close();
    });
  }, 120_000);

  /**
   * A run in another workspace and a run that does not exist answer the same
   * 404. Distinguishing them would tell a caller whether an id is real in a
   * tenant they cannot see.
   */
  // Fails if the header drops the original model, accepts a deleted
  // scenario, requires a scenario, or reads a sibling workspace's run.
  it('returns the original model and only links live scenarios in the run workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { db } = runtime;
      const graph = await insertActiveOrganizationGraph(db);
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const runScope = {
        orgId: scope.org_id,
        workspaceId: scope.workspace_id,
        createdBy: graph.user.id,
      };
      const sibling = await workspaceBuilder({
        orgId: runScope.orgId,
        createdBy: runScope.createdBy,
      }).insert(db);
      const vault = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      const topic = await db
        .insertInto('topics')
        .values({ ...scope, name: 'Welcome' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const scenario = await db
        .insertInto('scenarios')
        .values({
          ...scope,
          topic_id: topic.id,
          product_key: 'welcome',
          kind: 'named',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const version = await db
        .insertInto('scenario_versions')
        .values({
          ...scope,
          scenario_id: scenario.id,
          version: 1,
          ask_text: 'Send a welcome email',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const linked = await insertQueuedRun(db, runScope);
      const noScenario = await insertQueuedRun(db, runScope);
      const other = await insertQueuedRun(db, {
        ...runScope,
        workspaceId: sibling.id,
      });
      await db
        .updateTable('simulation_runs')
        .set({
          run_kind: 'scenario',
          scenario_kind: 'named',
          product_key: 'welcome',
          scenario_version_id: version.id,
          brand_vault_version_id: vault.id,
        })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', linked.run.id)
        .execute();

      const app = await buildReadApp({
        runtime,
        root: await recordRoot(),
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });
      try {
        const get = (id: string) =>
          app.inject({
            method: 'GET',
            url: `/v1/workspaces/${runScope.workspaceId}/simulations/${id}`,
            headers: { authorization: 'Bearer test-access-token' },
          });
        const check = async (
          id: string,
          agentModelId: string,
          scenarioId: string | null,
        ) => {
          const response = await get(id);
          expect(response.statusCode, response.body).toBe(200);
          expect(response.json()).toMatchObject({ agentModelId, scenarioId });
        };
        await check(linked.run.id, linked.model.id, scenario.id);
        await check(noScenario.run.id, noScenario.model.id, null);
        await db
          .updateTable('scenarios')
          .set(buildSoftDelete({ now: NOW, deletedBy: graph.user.id }))
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .where('id', '=', scenario.id)
          .execute();
        await check(linked.run.id, linked.model.id, null);
        expect((await get(other.run.id)).statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });
  }, 120_000);

  it('hides another workspace run behind the same answer as a missing one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const mine = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-mine-user',
        orgExternalAuthId: 'external-mine-org',
      });
      const theirs = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-theirs-user',
        orgExternalAuthId: 'external-theirs-org',
      });
      const theirRun = await insertQueuedRun(runtime.db, {
        orgId: theirs.organization.id,
        workspaceId: theirs.workspace.id,
        createdBy: theirs.user.id,
      });

      const app = await buildReadApp({
        runtime,
        root,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: mine.user.external_auth_id,
            externalAuthOrgId: mine.organization.external_auth_id ?? '',
          }),
      });
      const headers = { authorization: 'Bearer test-access-token' };

      // Asked for under my own workspace, with their run's id.
      const borrowed = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${mine.workspace.id}/simulations/${theirRun.run.id}`,
        headers,
      });
      expect(borrowed.statusCode).toBe(404);

      // And asking under their workspace finds nothing either: the run is
      // read with the caller's own organization, which does not hold it.
      const trespass = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${theirs.workspace.id}/simulations/${theirRun.run.id}`,
        headers,
      });
      expect(trespass.statusCode).toBeGreaterThanOrEqual(400);
      expect(trespass.statusCode).toBeLessThan(500);

      await app.close();
    });
  }, 120_000);
});

// Fails if a results read ignores its selected execution, pairs old answers
// with failed coverage, or borrows a run across a workspace boundary.
describe('simulation attempt results', () => {
  it('keeps selected-attempt results, failed rejudgments and tenant scopes separate', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const root = await recordRoot();
      const store = await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId(PROFILE),
        rootDirectory: root,
      });
      const readiness = await readinessConfig();
      roots.push(readiness.evidenceRoot);
      const mine = await insertActiveOrganizationGraph(runtime.db);
      const theirs = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'results-other-user',
        orgExternalAuthId: 'results-other-org',
      });
      const sibling = await workspaceBuilder({
        orgId: mine.organization.id,
        createdBy: mine.user.id,
        name: 'Mailer staging',
      }).insert(runtime.db);
      const scope = {
        orgId: mine.organization.id,
        workspaceId: mine.workspace.id,
        createdBy: mine.user.id,
      };
      const recorded = await insertReportedRun(runtime.db, store, scope);
      const vault = await runtime.db
        .insertInto('brand_vault_versions')
        .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workflow = await runtime.db
        .insertInto('workflows')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          title: 'Invoice delivery',
        })
        .returning(['id', 'product_key'])
        .executeTakeFirstOrThrow();
      const workflowVersion = await runtime.db
        .insertInto('workflow_versions')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          workflow_id: workflow.id,
          version: 1,
          brand_vault_version_id: vault.id,
          product_start: 'none',
          status: 'gating',
          content: JSON.stringify({
            schemaVersion: 1,
            claimKeys: [],
            seed: [],
            steps: [
              {
                key: 'send',
                title: 'Send the invoice email',
                cites: [vault.id],
                alternatives: [
                  {
                    key: 'api',
                    surface: 'api',
                    match: {
                      kind: 'request',
                      method: 'POST',
                      host: 'api.mailer.test',
                      path: '/emails',
                    },
                  },
                ],
              },
            ],
            results: [
              {
                key: 'delivered',
                title: 'Invoice email accepted',
                confirms: 'send',
                signals: [
                  {
                    key: 'accepted',
                    kind: 'request',
                    method: 'POST',
                    host: 'api.mailer.test',
                    path: '/emails',
                    status: '2xx',
                  },
                ],
              },
            ],
          }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('simulation_runs')
        .set({
          run_kind: 'gate',
          product_key: workflow.product_key,
          gate_run: 'known_good',
          workflow_version_id: workflowVersion.id,
          brand_vault_version_id: vault.id,
        })
        .where('id', '=', recorded.run.id)
        .execute();
      const second = await runtime.db
        .insertInto('simulation_executions')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          run_id: recorded.run.id,
          attempt: 2,
          runner_id: 'results-runner',
          lease_expires_at: NOW,
          started_at: NOW,
          ended_at: NOW,
          ending: 'finished',
          ending_cause: 'agent exited 0',
          closed_by: 'runner',
          record_parts: storedRecordParts,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('simulation_runs')
        .set({ current_execution_id: second.id })
        .where('id', '=', recorded.run.id)
        .execute();
      async function pass(
        executionId: string,
        seconds: number,
        vaultVersionId = vault.id,
      ) {
        return runtime.db
          .insertInto('simulation_judging_passes')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: recorded.run.id,
            execution_id: executionId,
            brand_vault_version_id: vaultVersionId,
            ...endedRunFingerprints,
            state: 'judged',
            record_complete: true,
            started_at: new Date(NOW.getTime() + seconds * 1000),
            ended_at: new Date(NOW.getTime() + seconds * 1000),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      }
      async function coverage(
        passId: string,
        kind:
          | 'discovery_available'
          | 'searches_before_answer'
          | 'mentioned'
          | 'reason_against'
          | 'outcome'
          | 'step_reached'
          | 'signal'
          | 'claimed_outcome',
        outcome: 'judged' | 'failed',
        current: boolean,
        version: number,
      ) {
        await runtime.db
          .insertInto('simulation_data_point_coverage')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: recorded.run.id,
            pass_id: passId,
            kind,
            version,
            outcome,
            is_current: current,
            failure_cause:
              outcome === 'failed'
                ? 'The evidence did not contain the cited words.'
                : null,
          })
          .execute();
      }
      const old = await pass(recorded.execution.id, 0);
      const current = await pass(second.id, 1);
      const failed = await pass(second.id, 2);
      await coverage(
        old.id,
        'discovery_available',
        'judged',
        false,
        KIND_VERSIONS.discovery_available,
      );
      await coverage(
        current.id,
        'discovery_available',
        'judged',
        false,
        KIND_VERSIONS.discovery_available,
      );
      await coverage(
        failed.id,
        'discovery_available',
        'failed',
        true,
        KIND_VERSIONS.discovery_available,
      );
      await runtime.db
        .insertInto('simulation_data_points')
        .values([
          {
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: recorded.run.id,
            pass_id: old.id,
            kind: 'discovery_available',
            version: KIND_VERSIONS.discovery_available,
            flag: true,
            is_current: false,
          },
          {
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: recorded.run.id,
            pass_id: current.id,
            kind: 'discovery_available',
            version: KIND_VERSIONS.discovery_available,
            flag: false,
            is_current: true,
          },
        ])
        .execute();
      await coverage(
        current.id,
        'searches_before_answer',
        'judged',
        true,
        KIND_VERSIONS.searches_before_answer,
      );
      await runtime.db
        .insertInto('simulation_data_points')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          run_id: recorded.run.id,
          pass_id: current.id,
          kind: 'searches_before_answer',
          version: KIND_VERSIONS.searches_before_answer,
          count: 3,
          is_current: true,
        })
        .execute();
      await coverage(
        current.id,
        'mentioned',
        'judged',
        true,
        KIND_VERSIONS.mentioned - 1,
      );
      await runtime.db
        .insertInto('simulation_data_points')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          run_id: recorded.run.id,
          pass_id: current.id,
          kind: 'mentioned',
          version: KIND_VERSIONS.mentioned - 1,
          subject_product_kind: 'unlisted',
          subject_unlisted_name: 'Postmark',
          flag: true,
          evidence_seq: 7,
          evidence_text: 'Use Postmark',
          is_current: true,
        })
        .execute();
      for (const kind of [
        'outcome',
        'step_reached',
        'signal',
        'claimed_outcome',
      ] as const)
        await coverage(current.id, kind, 'judged', true, KIND_VERSIONS[kind]);
      const pointScope = {
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        run_id: recorded.run.id,
        pass_id: current.id,
        is_current: true,
      };
      await runtime.db
        .insertInto('simulation_data_points')
        .values([
          {
            ...pointScope,
            kind: 'outcome',
            version: KIND_VERSIONS.outcome,
            outcome: 'didnt_get_there',
          },
          {
            ...pointScope,
            kind: 'step_reached',
            version: KIND_VERSIONS.step_reached,
            subject_step_key: 'send',
            flag: true,
            matched_alternative_key: 'api',
            evidence_seq: 4,
          },
          {
            ...pointScope,
            kind: 'signal',
            version: KIND_VERSIONS.signal,
            subject_signal_key: 'accepted',
            signal_verdict: 'not_done',
            deciding: true,
          },
          {
            ...pointScope,
            kind: 'claimed_outcome',
            version: KIND_VERSIONS.claimed_outcome,
            claimed_outcome: 'done',
            model_answered: 'test-judge',
            evidence_seq: 9,
            evidence_text: 'Invoice sent.',
          },
        ])
        .execute();
      const unreadableVault = await runtime.db
        .insertInto('brand_vault_versions')
        .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const partial = await pass(second.id, 3, unreadableVault.id);
      await coverage(
        partial.id,
        'reason_against',
        'failed',
        true,
        KIND_VERSIONS.reason_against,
      );
      await runtime.db
        .insertInto('simulation_data_points')
        .values({
          ...pointScope,
          pass_id: partial.id,
          kind: 'reason_against',
          version: KIND_VERSIONS.reason_against,
          subject_product_kind: 'competitor',
          subject_product_key: 'postmark',
          flag: true,
          evidence_seq: 7,
          evidence_text: 'Postmark costs too much for this ask.',
          model_answered: 'test-judge',
        })
        .execute();
      const open = await pass(second.id, 4);
      await runtime.db
        .updateTable('simulation_judging_passes')
        .set({ state: 'judging', record_complete: null, ended_at: null })
        .where('id', '=', open.id)
        .execute();
      const siblingRun = await insertQueuedRun(runtime.db, {
        ...scope,
        workspaceId: sibling.id,
      });
      const theirRun = await insertQueuedRun(runtime.db, {
        orgId: theirs.organization.id,
        workspaceId: theirs.workspace.id,
        createdBy: theirs.user.id,
      });
      const app = await buildReadApp({
        runtime,
        root,
        readiness,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: mine.user.external_auth_id,
            externalAuthOrgId: mine.organization.external_auth_id ?? '',
          }),
      });
      try {
        const headers = { authorization: 'Bearer test-access-token' };
        const path = `/v1/workspaces/${scope.workspaceId}/simulations/${recorded.run.id}/results`;
        const read = async (query = '') => {
          const response = await app.inject({
            method: 'GET',
            url: path + query,
            headers,
          });
          expect(response.statusCode).toBe(200);
          return simulationRunResultsSchema.parse(response.json());
        };
        const previous = await read('?attempt=1');
        expect(previous.attempt).toBe(1);
        expect(
          previous.sections.find(
            (section) => section.kind === 'discovery_available',
          ),
        ).toMatchObject({ state: 'judged', items: [{ value: 'Yes' }] });
        const latest = await read();
        expect(latest.attempt).toBe(2);
        expect(latest).toMatchObject({
          state: 'judging',
          recordComplete: null,
        });
        expect(
          latest.sections.find((section) => section.kind === 'reason_against'),
        ).toMatchObject({
          state: 'failed',
          cause: 'The evidence did not contain the cited words.',
          items: [],
        });
        const selectedRows = await findAttemptResults(runtime.db, {
          ...contextFor(mine),
          workspaceId: scope.workspaceId,
          runId: recorded.run.id,
          executionId: second.id,
        });
        expect(
          selectedRows
            .filter((row) => row.coverage_kind === 'discovery_available')
            .map((row) => row.coverage_pass_id),
        ).toEqual([failed.id]);

        expect(
          latest.sections.find((section) => section.kind === 'step_reached'),
        ).toMatchObject({
          items: [{ subject: 'Send the invoice email', seq: 4 }],
        });
        expect(
          latest.sections.find((section) => section.kind === 'signal'),
        ).toMatchObject({
          items: [
            {
              subject: 'Invoice email accepted · request',
              value: 'Not done · deciding signal',
            },
          ],
        });
        expect(
          latest.sections.find((section) => section.kind === 'claimed_outcome'),
        ).toMatchObject({
          items: [
            {
              value: 'Claimed done, but the workflow was not completed',
              seq: 9,
            },
          ],
        });

        expect(
          latest.sections.find(
            (section) => section.kind === 'discovery_available',
          ),
        ).toMatchObject({
          state: 'failed',
          cause: 'The evidence did not contain the cited words.',
          items: [],
        });
        expect(
          latest.sections.find(
            (section) => section.kind === 'searches_before_answer',
          ),
        ).toMatchObject({ state: 'judged', items: [{ value: '3' }] });
        expect(
          latest.sections.find((section) => section.kind === 'mentioned'),
        ).toMatchObject({
          state: 'earlier_version',
          items: [{ seq: 7, evidence: 'Use Postmark' }],
        });
        expect(
          latest.sections.find((section) => section.kind === 'final_choice'),
        ).toMatchObject({ state: 'not_judged', items: [] });
        expect(
          (
            await app.inject({
              method: 'GET',
              url: path + '?attempt=3',
              headers,
            })
          ).statusCode,
        ).toBe(404);
        for (const [workspaceId, runId] of [
          [scope.workspaceId, siblingRun.run.id],
          [sibling.id, recorded.run.id],
          [scope.workspaceId, theirRun.run.id],
          [theirs.workspace.id, theirRun.run.id],
        ]) {
          expect(
            (
              await app.inject({
                method: 'GET',
                url: `/v1/workspaces/${workspaceId}/simulations/${runId}/results`,
                headers,
              })
            ).statusCode,
          ).toBe(404);
        }
        await runtime.db
          .updateTable('simulation_data_point_coverage')
          .set({ outcome: 'judged', failure_cause: null })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('pass_id', '=', partial.id)
          .execute();
        expect(
          (await app.inject({ method: 'GET', url: path, headers })).statusCode,
        ).toBe(500);
        expect(
          (await app.inject({ method: 'GET', url: path })).statusCode,
        ).toBe(401);
      } finally {
        await app.close();
      }
    });
  });
});
