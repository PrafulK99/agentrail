import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  blobIntegrity,
  blobKey,
  storageProfileId,
} from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import {
  readWorkflowContent,
  type BrandVaultSnapshot,
  type SnapshotProduct,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { recordFromParts } from '../../src/modules/simulation-judging/record-steps.js';
import {
  buildFromAnswer,
  readsDoneByCode,
  recordEvents,
} from '../../src/modules/workflows/workflow-writing.js';
import {
  createWorkflowWritingService,
  type PlannedPair,
} from '../../src/modules/workflows/writing-service.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import {
  insertQueuedRun,
  seededStarter,
} from '../support/simulation-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

// JobBoard's "apply to a gig" on its API and its MCP server, with the real
// attempt D6 recorded on the API
// (test/fixtures/brand-discovery/attempt-records/jobboard-api-done); the
// writer's answer is the one code builds from, given here.
const FIXTURE = new URL(
  '../fixtures/brand-discovery/attempt-records/jobboard-api-done/',
  import.meta.url,
);
const JOB = 'jobboard/apply-to-a-gig';
const fact = <Value>(value: Value, entity?: { kind: string; key: string }) => ({
  id: randomUUID(),
  status: 'accepted' as const,
  value,
  sources: [],
  ...(entity === undefined ? {} : { entity }),
});
function jobboard(
  versionId: string,
  workspaceId: string,
  // Its MCP server as the vault lists it: by default named `jobboard`.
  mcp: { readonly key: string; readonly named: boolean } = {
    key: 'jobboard',
    named: true,
  },
): BrandVaultSnapshot {
  const line = {
    key: 'jobboard',
    facts: {
      name: [fact({ text: 'JobBoard' })],
      importance: [fact({ level: 4 })],
      category: [
        fact({ need: 'find paid work for AI agents', category: 'job board' }),
      ],
    },
    surfaces: [
      { kind: 'api', key: 'jobboard.test', facts: {} },
      {
        kind: 'mcp_server',
        key: mcp.key,
        facts: mcp.named ? { server_name: [fact({ name: 'jobboard' })] } : {},
      },
    ],
    capabilities: [
      {
        key: JOB,
        facts: {
          job: [fact({ text: 'apply to a gig' })],
          importance: [fact({ level: 4 })],
          done_on: [
            fact({}, { kind: 'api', key: 'jobboard.test' }),
            fact({}, { kind: 'mcp_server', key: mcp.key }),
          ],
        },
      },
    ],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  } as unknown as SnapshotProduct;
  return {
    schemaVersion: 2,
    workspaceId,
    versionId,
    company: {
      key: 'jobboard',
      facts: { name: [fact({ text: 'JobBoard' })] },
      surfaces: [],
      capabilities: [],
      plans: [],
      access_paths: [],
      markers: [],
      claims: [],
      situations: [],
    },
    products: [line],
    competitors: [],
  } as unknown as BrandVaultSnapshot;
}

async function workspace(executor: DatabaseExecutor) {
  const graph = await insertActiveOrganizationGraph(executor);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const vault = await executor
    .insertInto('brand_vault_versions')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { scope, versionId: vault.id, userId: graph.user.id };
}

async function withStore<T>(
  body: (store: Awaited<ReturnType<typeof createBlobStore>>) => Promise<T>,
) {
  const root = await mkdtemp(join(tmpdir(), 'workflows-from-attempts-'));
  try {
    return await body(
      await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId('records'),
        rootDirectory: root,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** An ended attempt row; with `record`, its files under its prefix. */
async function attempt(
  executor: DatabaseExecutor,
  store: Awaited<ReturnType<typeof createBlobStore>>,
  scope: { orgId: string; workspaceId: string },
  input: {
    surface: 'api' | 'mcp_server';
    result: 'done' | 'not_made';
    endedAt: Date;
    agent: unknown;
    record: boolean;
    /** The record's folder and files; JobBoard's API attempt by default. */
    from?: { readonly folder: URL; readonly names: readonly string[] };
  },
) {
  const prefix = `attempts/${randomUUID()}/`;
  const from = input.from ?? {
    folder: FIXTURE,
    names: ['stream.jsonl', 'network.jsonl'],
  };
  if (input.record)
    for (const name of from.names) {
      const bytes = await readFile(new URL(name, from.folder));
      await store.create({
        blobKey: blobKey(`${prefix}${name}`),
        body: Readable.from([bytes]),
        integrity: blobIntegrity({
          sha256: createHash('sha256').update(bytes).digest('hex'),
          byteCount: BigInt(bytes.byteLength),
        }),
        mediaType: 'application/octet-stream',
      });
    }
  const row = await executor
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'job',
      model: 'claude-opus-5-5',
      product_key: 'jobboard',
      capability_key: JOB,
      surface: input.surface,
      started_at: new Date(input.endedAt.getTime() - 60_000),
      ended_at: input.endedAt,
      result: input.result,
      record_prefix: input.record ? prefix : null,
      report: JSON.stringify({ agent: input.agent }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const SIGNED_IN_REPORT =
  '{"result": "done", "mode": "signed_in", "stoppedReason": null, "notMadeReason": null, "stoppedBy": null, "signedIn": {"surface": "sign_up", "url": "https://jobboard.test/api/members/login", "event": {"file": "network", "seq": 14}}, "signUpUrl": null, "signInUrl": "https://jobboard.test/api/members/login", "method": "password", "steps": [{"action": "Opened sign-in address", "where": "https://jobboard.test/api/members/login", "saw": "403 JSON error, no form (API endpoint)", "event": {"file": "network", "seq": 11}}, {"action": "POSTed login and password once", "where": "https://jobboard.test/api/members/login", "saw": "200 Authentication Passed with token", "event": {"file": "network", "seq": 14}}], "leftBehind": [], "waitUntil": null}';

const goal = {
  productKey: 'jobboard',
  capabilityKey: JOB,
  title: 'Apply to a gig',
  outcome: 'An application to an open gig was accepted by JobBoard.',
  starter: null,
};

describe('workflows from attempts', () => {
  // Fails if someone keys the store's replay check on the vault version (an
  // attempt-written version would never be stored after the goal), lets a
  // version be written twice from one attempt, gates a version with no
  // steps, or drops the proof link.
  it('stores goals at the first publish, then a proven version from the attempt that applied, once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });

        // The first publish: a goal on each surface, never gated.
        const first = await service.plan(scope, versionId, { evidence: false });
        expect(first.goals.map(({ capabilityKey }) => capabilityKey)).toEqual([
          JOB,
        ]);
        // The company's own name goes to the goal writer, so its outcome
        // spells it as the Brand Vault does (not "Jobboard").
        expect(first.goals[0]).toMatchObject({
          company: 'JobBoard',
          line: 'JobBoard: find paid work for AI agents (job board)',
        });
        const goals = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: first.pairs,
          goals: [goal],
          written: [],
        });
        expect(goals.gating).toEqual([]);
        expect(goals.notGated).toHaveLength(2);

        // The attempt that applied, on the API.
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        const attemptId = await attempt(db, store, scope, {
          surface: 'api',
          result: 'done',
          endedAt: new Date('2026-11-21T07:06:00Z'),
          agent: report,
          record: true,
        });
        const settled = await service.plan(scope, versionId, {
          evidence: true,
        });
        const api = settled.pairs.find(({ surface }) => surface === 'api');
        expect(api?.write).toEqual({
          kind: 'attempt',
          attemptId,
          mode: 'recording',
        });
        const evidence = await service.evidence(
          scope,
          versionId,
          api as PlannedPair,
        );
        if (evidence.kind !== 'evidence' || evidence.record === null)
          throw new Error('no evidence');
        const apply = evidence.events.find(({ text }) =>
          text.startsWith('request POST jobboard.test/api/applications'),
        );
        const built = buildFromAnswer({
          answer: {
            title: 'Apply to a gig',
            steps: [
              { title: 'Apply to the gig', event: apply!.id, varies: [] },
            ],
            done_by: apply!.id,
          },
          events: evidence.events,
          surface: 'api',
          source: { record: 'attempt', id: attemptId },
          writtenFrom: { kind: 'attempt', attemptId, result: 'done' },
          job: { text: 'apply to a gig', outcome: goal.outcome },
        });
        if (built.kind !== 'written') throw new Error(JSON.stringify(built));
        expect(readsDoneByCode(evidence.record, built.content)).toBe(true);
        const written = [
          {
            productKey: 'jobboard',
            capabilityKey: JOB,
            surface: 'api' as const,
            content: built.content,
            basis: 'proven' as const,
            provenAttemptId: attemptId,
          },
        ];
        const stored = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: settled.pairs,
          goals: [],
          written,
        });
        expect(stored.gating).toHaveLength(1);
        expect(stored.notGated).toEqual([]);
        const row = await db
          .selectFrom('workflow_versions')
          .select([
            'status',
            'basis',
            'proven_attempt_id',
            'version',
            'content',
          ])
          .where('id', '=', stored.gating[0]!)
          .executeTakeFirstOrThrow();
        expect(row).toMatchObject({
          status: 'gating',
          basis: 'proven',
          proven_attempt_id: attemptId,
          version: 2,
        });
        expect(readWorkflowContent(row.content).job?.outcome).toBe(
          goal.outcome,
        );

        // The same attempt again (a replayed step, a second event): nothing.
        const again = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: settled.pairs,
          goals: [],
          written,
        });
        expect(again.gating).toEqual([]);

        // A ready version from before stays in use while the attempt's
        // version is gated: the attempt is not written from again.
        await db
          .updateTable('workflow_versions')
          .set({ status: 'ready' })
          .where('workflow_id', '=', stored.workflows[`jobboard\n${JOB}\napi`]!)
          .where('version', '=', 1)
          .execute();
        const later = await service.plan(scope, versionId, { evidence: true });
        expect(
          later.pairs.find(({ surface }) => surface === 'api'),
        ).toBeUndefined();
      });
    });
  }, 120_000);

  // Fails if someone has the writer's reach name the product's MCP server
  // by its vault name again (`server_name`, else its URL): a real attempt's
  // calls on AcmeBot's server, which has no `server_name`, would all be
  // dropped, as checkpoint 5 found ("nothing on the MCP server").
  it("keeps a real attempt's calls on an MCP server the vault names by its URL", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const snapshot = jobboard(versionId, scope.workspaceId, {
          key: 'https://mcp.acmebot.test/mcp',
          named: false,
        });
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(snapshot),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve([]),
        });
        const first = await service.plan(scope, versionId, { evidence: false });
        await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: first.pairs,
          goals: [goal],
          written: [],
        });
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        await attempt(db, store, scope, {
          surface: 'mcp_server',
          result: 'done',
          endedAt: new Date('2026-11-21T13:33:00Z'),
          agent: report,
          record: true,
          from: {
            folder: new URL(
              '../fixtures/brand-discovery/attempt-records/acmebot-mcp-job/',
              import.meta.url,
            ),
            names: ['stream.jsonl'],
          },
        });
        const settled = await service.plan(scope, versionId, {
          evidence: true,
        });
        const mcp = settled.pairs.find(
          ({ surface }) => surface === 'mcp_server',
        );
        const evidence = await service.evidence(
          scope,
          versionId,
          mcp as PlannedPair,
        );
        expect(evidence.kind).toBe('evidence');
        if (evidence.kind !== 'evidence') return;
        expect(
          evidence.events
            .map(({ text }) => text)
            .filter((text) => text.includes('add_answer')),
        ).toHaveLength(2);
      });
    });
  }, 120_000);

  // Moving up (brand discovery's workflows LLD, D17). Fails if someone stores
  // a version from a run without the proof link, twice from one run, or
  // beside a version in use the run did not run.
  it('stores a version proven on a run judged done, once, and only while that run’s version is in use', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId, userId } = await workspace(db);
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const first = await service.plan(scope, versionId, { evidence: false });
        const goals = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: first.pairs,
          goals: [goal],
          written: [],
        });
        const workflowId = goals.workflows[`jobboard\n${JOB}\napi`]!;
        const goalVersion = await db
          .selectFrom('workflow_versions')
          .select('id')
          .where('workflow_id', '=', workflowId)
          .executeTakeFirstOrThrow();
        // A run of the goal, judged done (its record stands in as D6's
        // JobBoard attempt). Which runs move up is moving up's read; the
        // store reads only the run's version.
        const { run } = await insertQueuedRun(db, {
          ...scope,
          createdBy: userId,
        });
        await db
          .updateTable('simulation_runs')
          .set({
            run_kind: 'gate',
            gate_run: 'known_good',
            product_key: 'jobboard',
            brand_vault_version_id: versionId,
            workflow_version_id: goalVersion.id,
          })
          .where('id', '=', run.id)
          .execute();

        const planned = await service.runPlan(scope, {
          workflowId,
          runId: run.id,
        });
        if (planned.kind !== 'write') throw new Error(JSON.stringify(planned));
        expect(planned.pair).toMatchObject({
          surface: 'api',
          outcome: goal.outcome,
          versionInUseId: goalVersion.id,
        });

        const record = recordFromParts({
          agent: 'claude-code',
          startedAt: new Date('2026-11-21T07:05:00Z'),
          stream: await readFile(new URL('stream.jsonl', FIXTURE), 'utf8'),
          network: await readFile(new URL('network.jsonl', FIXTURE), 'utf8'),
          stateRead: null,
          files: null,
          filesBefore: null,
          simulatedUser: [],
          browserPages: null,
          browserCommands: null,
          networkComplete: true,
          browserAddress: null,
          codexSessions: [],
        });
        const events = recordEvents(
          record,
          { hosts: ['jobboard.test'], mcpServers: [], binaries: [] },
          'api',
        );
        const apply = events.find(({ text }) =>
          text.startsWith('request POST jobboard.test/api/applications'),
        )!;
        const built = buildFromAnswer({
          answer: {
            title: 'Apply to a gig',
            steps: [{ title: 'Apply to the gig', event: apply.id, varies: [] }],
            done_by: apply.id,
          },
          events,
          surface: 'api',
          source: { record: 'run', id: run.id },
          writtenFrom: { kind: 'run', runId: run.id },
          job: { text: 'apply to a gig', outcome: goal.outcome },
        });
        if (built.kind !== 'written') throw new Error(JSON.stringify(built));
        const input = {
          versionId,
          model: 'gpt-6-luna',
          pair: planned.pair,
          runId: run.id,
          content: built.content,
        };

        const stored = await service.storeFromRun(scope, input);
        if (stored.kind !== 'stored') throw new Error(JSON.stringify(stored));
        expect(
          await db
            .selectFrom('workflow_versions')
            .select(['status', 'basis', 'proven_run_id', 'version'])
            .where('id', '=', stored.versionId)
            .executeTakeFirstOrThrow(),
        ).toEqual({
          status: 'gating',
          basis: 'proven',
          proven_run_id: run.id,
          version: 2,
        });

        // The same run again (a replayed step): the version in use is now
        // the one it wrote, so nothing more is stored.
        expect(await service.storeFromRun(scope, input)).toMatchObject({
          kind: 'nothing',
        });
        expect(
          await service.runPlan(scope, { workflowId, runId: run.id }),
        ).toMatchObject({ kind: 'nothing' });
      });
    });
  }, 120_000);

  // Fails if someone keeps a goal on a surface the attempt found has no way
  // to do the job, or archives one silently.
  it('archives the goal of a surface that does not offer the job, with its audit fact', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const first = await service.plan(scope, versionId, { evidence: false });
        const goals = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: first.pairs,
          goals: [goal],
          written: [],
        });
        await attempt(db, store, scope, {
          surface: 'mcp_server',
          result: 'not_made',
          endedAt: new Date('2026-11-21T07:08:00Z'),
          agent: { result: 'not_made', notMadeReason: 'not_offered_here' },
          record: false,
        });
        const settled = await service.plan(scope, versionId, {
          evidence: true,
        });
        const stored = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: settled.pairs,
          goals: [],
          written: [],
        });
        expect(stored.archived).toBe(1);
        const mcp = goals.workflows[`jobboard\n${JOB}\nmcp_server`]!;
        const workflow = await db
          .selectFrom('workflows')
          .select(['deleted_at'])
          .where('id', '=', mcp)
          .executeTakeFirstOrThrow();
        expect(workflow.deleted_at).not.toBeNull();
        const audit = await db
          .selectFrom('audit_events')
          .select('action')
          .where('resource_id', '=', mcp)
          .execute();
        expect(audit.map(({ action }) => action)).toEqual([
          'workflow.archived',
        ]);
      });
    });
  }, 120_000);

  // Fails if someone reads the starter a version written from an attempt
  // copies before this store's own goal row: the version runs use would
  // start in an empty repository.
  it('gives a version written in the same store as its goal the goal’s starter', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const nextjs = await seededStarter(db);
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        const attemptId = await attempt(db, store, scope, {
          surface: 'api',
          result: 'done',
          endedAt: new Date('2026-11-21T07:06:00Z'),
          agent: report,
          record: true,
        });
        // No workflow yet: the goal and the attempt's version in one store.
        const plan = await service.plan(scope, versionId, { evidence: true });
        const api = plan.pairs.find(({ surface }) => surface === 'api')!;
        expect(api).toMatchObject({ goal: true, write: { kind: 'attempt' } });
        const evidence = await service.evidence(scope, versionId, api);
        if (evidence.kind !== 'evidence') throw new Error('no evidence');
        const apply = evidence.events.find(({ text }) =>
          text.startsWith('request POST jobboard.test/api/applications'),
        )!;
        const built = buildFromAnswer({
          answer: {
            title: 'Apply to a gig',
            steps: [{ title: 'Apply to the gig', event: apply.id, varies: [] }],
            done_by: apply.id,
          },
          events: evidence.events,
          surface: 'api',
          source: { record: 'attempt', id: attemptId },
          writtenFrom: { kind: 'attempt', attemptId, result: 'done' },
          job: { text: 'apply to a gig', outcome: goal.outcome },
        });
        if (built.kind !== 'written') throw new Error(JSON.stringify(built));
        const stored = await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: plan.pairs,
          goals: [{ ...goal, starter: 'nextjs' }],
          written: [
            {
              productKey: 'jobboard',
              capabilityKey: JOB,
              surface: 'api',
              content: built.content,
              basis: 'proven',
              provenAttemptId: attemptId,
            },
          ],
        });
        const rows = await db
          .selectFrom('workflow_versions')
          .select(['version', 'starter_repository_id'])
          .where('workflow_id', '=', stored.workflows[`jobboard\n${JOB}\napi`]!)
          .orderBy('version')
          .execute();
        expect(rows).toEqual([
          { version: 1, starter_repository_id: nextjs.id },
          { version: 2, starter_repository_id: nextjs.id },
        ]);
      });
    });
  }, 120_000);

  // JobBoard's API apply at checkpoint 5: its goal (v1) has no starter, a
  // docs draft (v2) picked nextjs, and the version proven from an attempt
  // (v3) took nextjs from the draft. Fails if someone lets a version written
  // from an attempt carry a docs draft's starter rather than its goal's,
  // directly or through a version proven from a run of the draft.
  it('gives a version written from an attempt its goal’s starter, never a docs draft’s', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const nextjs = await seededStarter(db);
        const workflow = await db
          .insertInto('workflows')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            product_key: 'jobboard',
            capability_key: JOB,
            surface: 'api',
            title: 'Apply to a gig',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const content = (
          writtenFrom:
            { kind: 'job' | 'docs' } | { kind: 'run'; runId: string },
        ) =>
          JSON.stringify({
            schemaVersion: 2,
            job: { text: 'apply to a gig', outcome: goal.outcome },
            writtenFrom,
            steps: [],
            results: [
              {
                key: 'r1',
                title: goal.outcome,
                confirms: null,
                signals: [
                  {
                    kind: 'judge',
                    key: 'r1a',
                    templateId: 'job_done',
                    slot: 'outcome',
                  },
                ],
              },
            ],
            claimKeys: [],
            seed: [],
          });
        await db
          .insertInto('workflow_versions')
          .values([
            {
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              workflow_id: workflow.id,
              version: 1,
              content: content({ kind: 'job' }),
              brand_vault_version_id: versionId,
              product_start: 'test_account',
              status: 'not_gated',
              basis: 'goal_only',
            },
            {
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              workflow_id: workflow.id,
              version: 2,
              content: content({ kind: 'docs' }),
              brand_vault_version_id: versionId,
              starter_repository_id: nextjs.id,
              starter_revision: nextjs.ref,
              product_start: 'test_account',
              status: 'superseded',
              basis: 'grounded',
            },
            // Written from a run of the draft, so on the draft's starter.
            {
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              workflow_id: workflow.id,
              version: 3,
              content: content({
                kind: 'run',
                runId: '01a1ffaa-1ed9-7000-8000-000000000001',
              }),
              brand_vault_version_id: versionId,
              starter_repository_id: nextjs.id,
              starter_revision: nextjs.ref,
              product_start: 'test_account',
              status: 'gating',
              basis: 'grounded',
            },
          ])
          .execute();
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        const attemptId = await attempt(db, store, scope, {
          surface: 'api',
          result: 'done',
          endedAt: new Date('2026-11-21T19:20:00Z'),
          agent: report,
          record: true,
        });
        const plan = await service.plan(scope, versionId, { evidence: true });
        const api = plan.pairs.find(({ surface }) => surface === 'api')!;
        const evidence = await service.evidence(scope, versionId, api);
        if (evidence.kind !== 'evidence') throw new Error('no evidence');
        const apply = evidence.events.find(({ text }) =>
          text.startsWith('request POST jobboard.test/api/applications'),
        )!;
        const built = buildFromAnswer({
          answer: {
            title: 'Apply to a gig',
            steps: [{ title: 'Apply to the gig', event: apply.id, varies: [] }],
            done_by: apply.id,
          },
          events: evidence.events,
          surface: 'api',
          source: { record: 'attempt', id: attemptId },
          writtenFrom: { kind: 'attempt', attemptId, result: 'done' },
          job: { text: 'apply to a gig', outcome: goal.outcome },
        });
        if (built.kind !== 'written') throw new Error(JSON.stringify(built));
        await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: plan.pairs,
          goals: [],
          written: [
            {
              productKey: 'jobboard',
              capabilityKey: JOB,
              surface: 'api',
              content: built.content,
              basis: 'proven',
              provenAttemptId: attemptId,
            },
          ],
        });
        expect(
          await db
            .selectFrom('workflow_versions')
            .select(['version', 'starter_repository_id'])
            .where('workflow_id', '=', workflow.id)
            .orderBy('version')
            .execute(),
        ).toEqual([
          { version: 1, starter_repository_id: null },
          { version: 2, starter_repository_id: nextjs.id },
          { version: 3, starter_repository_id: nextjs.id },
          { version: 4, starter_repository_id: null },
        ]);
      });
    });
  }, 120_000);

  // Fails if someone lets the mix add a job back on a surface a person
  // removed it from (unticked on adding it, or moved off), even once an
  // attempt there did the job (decided 2026-11-21).
  it('adds no workflow on a surface a person removed the job from', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        await db
          .insertInto('workflow_surfaces_removed')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            product_key: 'jobboard',
            capability_key: JOB,
            surface: 'api',
          })
          .execute();
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        await attempt(db, store, scope, {
          surface: 'api',
          result: 'done',
          endedAt: new Date('2026-11-21T07:06:00Z'),
          agent: report,
          record: true,
        });
        const plan = await service.plan(scope, versionId, { evidence: true });
        expect(
          plan.pairs
            .filter(({ capabilityKey }) => capabilityKey === JOB)
            .map(({ surface }) => surface),
        ).toEqual(['mcp_server']);
        await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: plan.pairs,
          goals: [goal],
          written: [],
        });
        expect(
          await db
            .selectFrom('workflows')
            .select('surface')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .execute(),
        ).toEqual([{ surface: 'mcp_server' }]);
      });
    });
  }, 120_000);

  // Fails if the store trusts its plan: a person can remove the job from a
  // surface while the run's model calls are in flight, after the plan.
  it('adds no workflow on a surface removed between the plan and the store', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        await attempt(db, store, scope, {
          surface: 'api',
          result: 'done',
          endedAt: new Date('2026-11-21T07:06:00Z'),
          agent: report,
          record: true,
        });
        const plan = await service.plan(scope, versionId, { evidence: true });
        expect(
          plan.pairs
            .filter(({ capabilityKey }) => capabilityKey === JOB)
            .map(({ surface }) => surface),
        ).toEqual(['mcp_server', 'api']);
        await db
          .insertInto('workflow_surfaces_removed')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            product_key: 'jobboard',
            capability_key: JOB,
            surface: 'api',
          })
          .execute();
        await service.store(scope, {
          versionId,
          model: 'gpt-6-luna',
          pairs: plan.pairs,
          goals: [goal],
          written: [],
        });
        expect(
          await db
            .selectFrom('workflows')
            .select('surface')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .execute(),
        ).toEqual([{ surface: 'mcp_server' }]);
      });
    });
  }, 120_000);

  // Fails if someone writes a version from an attempt beside a person's
  // version (decided 2026-11-21: a person's version stays in use until a
  // person edits again). Written there, it could never be used, and its gate
  // passing would make a second ready version, which the database refuses.
  it('writes nothing beside a person’s version, however good the attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const graph = await insertActiveOrganizationGraph(db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        const vault = await db
          .insertInto('brand_vault_versions')
          .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
          .returning('id')
          .executeTakeFirstOrThrow();
        const versionId = vault.id;
        // A person's workflow of the job on the API, with their own steps.
        const workflow = await db
          .insertInto('workflows')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            product_key: 'jobboard',
            capability_key: JOB,
            surface: 'api',
            title: 'Apply to a gig',
            created_by: graph.user.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const person = await db
          .insertInto('workflow_versions')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            workflow_id: workflow.id,
            version: 1,
            content: JSON.stringify({
              schemaVersion: 2,
              job: { text: 'apply to a gig', outcome: goal.outcome },
              writtenFrom: { kind: 'person' },
              steps: [],
              results: [
                {
                  key: 'r1',
                  title: goal.outcome,
                  confirms: null,
                  signals: [
                    {
                      kind: 'judge',
                      key: 'r1a',
                      templateId: 'job_done',
                      slot: 'outcome',
                    },
                  ],
                },
              ],
              claimKeys: [],
              seed: [],
            }),
            brand_vault_version_id: versionId,
            product_start: 'test_account',
            status: 'gating',
            created_by: graph.user.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.resolve(jobboard(versionId, scope.workspaceId)),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const report = JSON.parse(
          await readFile(new URL('report.json', FIXTURE), 'utf8'),
        ) as unknown;
        const attemptId = await attempt(db, store, scope, {
          surface: 'api',
          result: 'done',
          endedAt: new Date('2026-11-21T07:06:00Z'),
          agent: report,
          record: true,
        });
        expect(attemptId).toBeDefined();
        const plan = await service.plan(scope, versionId, { evidence: true });
        expect(
          plan.pairs.filter(
            (pair) => pair.capabilityKey === JOB && pair.surface === 'api',
          ),
        ).toEqual([]);
        const kept = await db
          .selectFrom('workflow_versions')
          .select(['id', 'status'])
          .where('workflow_id', '=', workflow.id)
          .execute();
        expect(kept).toEqual([{ id: person.id, status: 'gating' }]);
      });
    });
  }, 120_000);

  // Fails if someone writes a second getting started on the company's main
  // line beside the one a workspace already has (Mailer's account moved
  // from Automations to Emails), drops the moved one's id (its versions
  // would be left behind), leaves its scenarios on the old line (its runs
  // would count there), leaves its title, job or outcome naming the old
  // line or edits the version it had instead of writing a new one, leaves
  // a ready one's old words in use, words a move that kept its line,
  // moves one a person wrote a version of, or keeps a
  // place a workflow leaves in the same move as taken (Automations' own
  // would get a second one).
  it("moves a generated getting started to the company's main line, and leaves a person's", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        // The goal writer named the line, as the Brand Vault spells it.
        const outcome =
          'Automations was ready to send a first email from the new account.';
        // Fact ids rise in the order research wrote them (UUIDv7): Emails,
        // then Automations. Both lines carry importance 4, so the key order
        // once filed the company-wide account under Automations.
        let written = 0;
        const ordered = <Value>(value: Value) => ({
          id: `019a0000-0000-7000-8000-${String((written += 1)).padStart(12, '0')}`,
          status: 'accepted' as const,
          value,
          sources: [],
        });
        const line = (key: string, name: string) =>
          ({
            key,
            facts: {
              name: [ordered({ text: name })],
              importance: [ordered({ level: 4 })],
            },
            surfaces: [],
            capabilities: [],
            plans: [],
            access_paths: [],
            markers: [],
            claims: [],
            situations: [],
          }) as unknown as SnapshotProduct;
        const emails = line('emails', 'Emails');
        const automations = line('automations', 'Automations');
        // Automations' own web app, beside the company's.
        const automationsOwn = {
          ...automations,
          surfaces: [
            { kind: 'web_app', key: 'automations.mailer.test', facts: {} },
          ],
        } as unknown as SnapshotProduct;
        const mailer = (
          versionId: string,
          workspaceId: string,
          ownApp: boolean,
        ) =>
          ({
            schemaVersion: 2,
            workspaceId,
            versionId,
            company: {
              key: 'mailer',
              facts: { name: [fact({ text: 'Mailer' })] },
              surfaces: [{ kind: 'web_app', key: 'mailer.test', facts: {} }],
              capabilities: [],
              plans: [],
              access_paths: [],
              markers: [],
              claims: [],
              situations: [],
            },
            products: [ownApp ? automationsOwn : automations, emails],
            competitors: [],
          }) as unknown as BrandVaultSnapshot;

        const gettingStarted = async (
          byPerson: boolean,
          ownApp = false,
          status: 'not_gated' | 'ready' = 'not_gated',
        ) => {
          const { scope, versionId, userId } = await workspace(db);
          // When both web apps shared Automations, Automations' own held
          // the key naming it.
          const insert = (capabilityKey: string) =>
            db
              .insertInto('workflows')
              .values({
                org_id: scope.orgId,
                workspace_id: scope.workspaceId,
                product_key: 'automations',
                capability_key: capabilityKey,
                surface: 'web_app',
                title: 'Get started with Automations',
              })
              .returning('id')
              .executeTakeFirstOrThrow();
          const workflow = await insert('automations/getting-started');
          const own = ownApp
            ? await insert(
                'automations/getting-started-automations.mailer.test',
              )
            : undefined;
          await db
            .insertInto('workflow_versions')
            .values(
              [workflow.id, ...(own === undefined ? [] : [own.id])].map(
                (workflowId) => ({
                  org_id: scope.orgId,
                  workspace_id: scope.workspaceId,
                  workflow_id: workflowId,
                  version: 1,
                  content: JSON.stringify({
                    schemaVersion: 2,
                    job: { text: 'get started with Automations', outcome },
                    writtenFrom: { kind: byPerson ? 'person' : 'job' },
                    steps: [],
                    results: [
                      {
                        key: 'r1',
                        title: outcome,
                        confirms: null,
                        signals: [
                          {
                            kind: 'judge',
                            key: 'r1a',
                            templateId: 'job_done',
                            slot: 'outcome',
                          },
                        ],
                      },
                    ],
                    claimKeys: [],
                    seed: [],
                  }),
                  brand_vault_version_id: versionId,
                  product_start: 'test_account',
                  status,
                  basis: byPerson ? null : 'goal_only',
                  created_by: byPerson ? userId : null,
                }),
              ),
            )
            .execute();
          // Its ask, filed under the line it was written on.
          const topic = await db
            .insertInto('topics')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              name: 'mailer',
              created_by: userId,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await db
            .insertInto('scenarios')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              product_key: 'automations',
              topic_id: topic.id,
              workflow_id: workflow.id,
              kind: 'named',
            })
            .execute();
          // A sign-up the plan can write from, so it plans the next version.
          if (!byPerson && !ownApp)
            await db
              .insertInto('brand_attempts')
              .values({
                org_id: scope.orgId,
                workspace_id: scope.workspaceId,
                kind: 'getting_in',
                model: 'claude-opus-5-5',
                surface: 'web_app',
                started_at: new Date('2026-11-21T19:16:00Z'),
                ended_at: new Date('2026-11-21T19:17:00Z'),
                result: 'done',
                record_prefix: null,
                report: `{"agent":${SIGNED_IN_REPORT.replace('"signed_in"', '"signed_up"')}}`,
              })
              .execute();
          const service = createWorkflowWritingService({
            database: db,
            snapshots: {
              readVaultSnapshot: () =>
                Promise.resolve(mailer(versionId, scope.workspaceId, ownApp)),
              currentVersionId: () => Promise.resolve(versionId),
            },
            records: { database: db, store, storageProfile: 'records' },
            jobHosts: () => Promise.resolve(['mailer.test']),
          });
          const moved = await service.moveGettingStarted(scope, versionId);
          const plan = await service.plan(scope, versionId, {
            evidence: true,
          });
          const rows = await db
            .selectFrom('workflows')
            .select(['id', 'product_key', 'capability_key'])
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .execute();
          const named = await db
            .selectFrom('workflows')
            .select('title')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .where('id', '=', workflow.id)
            .executeTakeFirstOrThrow();
          const versions = (
            await db
              .selectFrom('workflow_versions')
              .select(['version', 'status', 'content'])
              .where('org_id', '=', scope.orgId)
              .where('workspace_id', '=', scope.workspaceId)
              .where('workflow_id', '=', workflow.id)
              .orderBy('version')
              .execute()
          ).map(({ version, status, content }) => {
            const read = readWorkflowContent(content);
            return {
              version,
              status,
              job: read.job,
              result: read.results[0]?.title,
            };
          });
          const versionCounts = await db
            .selectFrom('workflow_versions')
            .select(['workflow_id', (eb) => eb.fn.countAll<number>().as('n')])
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .groupBy('workflow_id')
            .execute();
          const scenarioLines = await db
            .selectFrom('scenarios')
            .select('product_key')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .execute();
          return {
            workflowId: workflow.id,
            ownId: own?.id,
            moved,
            plan,
            rows,
            scenarioLines,
            named,
            versions,
            versionsOf: (id: string | undefined) =>
              Number(
                versionCounts.find((row) => row.workflow_id === id)?.n ?? 0,
              ),
          };
        };

        const generated = await gettingStarted(false);
        expect(generated.moved).toMatchObject({ moved: 1 });
        // A new version in the new line's words; the one it had is unchanged.
        expect(generated.versions).toEqual([
          {
            version: 1,
            status: 'not_gated',
            job: { text: 'get started with Automations', outcome },
            result: outcome,
          },
          {
            version: 2,
            status: 'not_gated',
            job: {
              text: 'get started with Emails',
              outcome:
                'Emails was ready to send a first email from the new account.',
            },
            result:
              'Emails was ready to send a first email from the new account.',
          },
        ]);
        expect(generated.moved.notGated).toHaveLength(1);
        expect(generated.rows).toEqual([
          {
            id: generated.workflowId,
            product_key: 'emails',
            capability_key: 'emails/getting-started',
          },
        ]);
        // Its runs take their line from its scenario.
        expect(generated.scenarioLines).toEqual([{ product_key: 'emails' }]);
        // Named for the line it now sits at.
        expect(generated.named).toEqual({ title: 'Get started with Emails' });
        // Its versions stay as written; the next is in the new line's words.
        expect(
          generated.plan.pairs.find(
            ({ capabilityKey }) => capabilityKey === 'emails/getting-started',
          )?.jobText,
        ).toBe('get started with Emails');

        const persons = await gettingStarted(true);
        expect(persons.moved).toEqual({ moved: 0, notGated: [], archived: 0 });
        expect(persons.versions).toHaveLength(1);
        expect(persons.rows).toEqual([
          {
            id: persons.workflowId,
            product_key: 'automations',
            capability_key: 'automations/getting-started',
          },
        ]);
        expect(persons.scenarioLines).toEqual([{ product_key: 'automations' }]);
        expect(persons.named).toEqual({
          title: 'Get started with Automations',
        });
        // Both web apps shared Automations; the company's moves to Emails,
        // and Automations' own takes the plain key it vacated, in one run.
        const shared = await gettingStarted(false, true);
        expect(shared.moved.moved).toBe(2);
        // Only the company's changed line: Automations' own, which kept its
        // line, gets no new version.
        expect([
          shared.versionsOf(shared.workflowId),
          shared.versionsOf(shared.ownId),
        ]).toEqual([2, 1]);
        // A ready one's copy is ready at once and its source leaves use, so
        // no run reads the line it left while a gate runs.
        const ready = await gettingStarted(false, false, 'ready');
        expect(
          ready.versions.map(({ version, status }) => ({ version, status })),
        ).toEqual([
          { version: 1, status: 'superseded' },
          { version: 2, status: 'ready' },
        ]);
        expect(ready.moved.notGated).toHaveLength(1);
        expect(
          shared.rows
            .map(
              (row) =>
                `${row.id === shared.workflowId ? 'company' : 'own'} ${row.capability_key}`,
            )
            .sort(),
        ).toEqual([
          'company emails/getting-started',
          'own automations/getting-started',
        ]);
        // Every planned getting started is one that exists: none is new.
        expect(
          shared.plan.pairs.filter(
            (pair) =>
              !shared.rows.some(
                (row) =>
                  row.product_key === pair.productKey &&
                  row.capability_key === pair.capabilityKey,
              ),
          ),
        ).toEqual([]);
        // Nothing is planned on Emails beside the person's one.
        expect(
          persons.plan.pairs.filter(
            ({ productKey }) => productKey === 'emails',
          ),
        ).toEqual([]);
      });
    });
  }, 120_000);

  // JobBoard at checkpoint 5 (round 3, attempt 01a1ff8a-018b): getting in
  // signed in with the login an earlier attempt made, and getting started
  // was written from that sign-in: the writer chose no step. Fails if
  // someone lets an attempt that only got in with a login it had (signed in,
  // or found its session still valid) stand for getting started.
  it('writes getting started from no attempt that only signed in', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId } = await workspace(db);
        const base = jobboard(versionId, scope.workspaceId);
        const snapshot = {
          ...base,
          company: {
            ...base.company,
            surfaces: [
              { kind: 'sign_up', key: 'jobboard.test/api/members', facts: {} },
            ],
          },
        } as unknown as BrandVaultSnapshot;
        // Its report as the agent sent it (no secret in it).
        await db
          .insertInto('brand_attempts')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind: 'getting_in',
            model: 'claude-opus-5-5',
            surface: 'sign_up',
            started_at: new Date('2026-11-21T19:16:00Z'),
            ended_at: new Date('2026-11-21T19:17:00Z'),
            result: 'done',
            record_prefix: null,
            report: `{"agent":${SIGNED_IN_REPORT}}`,
          })
          .execute();
        // A newer one that found its stored session still valid, as a web
        // app's re-run does: it got in with a login it had, too.
        await db
          .insertInto('brand_attempts')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind: 'getting_in',
            model: 'claude-opus-5-5',
            surface: 'sign_up',
            started_at: new Date('2026-11-21T19:30:00Z'),
            ended_at: new Date('2026-11-21T19:31:00Z'),
            result: 'done',
            record_prefix: null,
            report: `{"agent":${SIGNED_IN_REPORT.replace('"signed_in"', '"state_valid"')}}`,
          })
          .execute();
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(snapshot),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const plan = await service.plan(scope, versionId, { evidence: true });
        const started = plan.pairs.find(({ gettingStarted }) => gettingStarted);
        expect(started).toBeDefined();
        // No attempt stands for it: only the goal is written.
        expect(started?.write).toEqual({ kind: 'nothing' });
      });
    });
  }, 120_000);

  // JobBoard at checkpoint 5's final check: research now holds one sign-up
  // surface, jobboard.test/api/members, but the getting started written for
  // the docs page it once took for a second one stayed. Fails if someone
  // leaves a generated getting started for a surface research no longer
  // holds, archives the one still in use, or archives a person's; or
  // leaves a surface-less workflow (its catch-all step) beside the job's
  // workflow on a surface, or archives one whose job has none on a surface.
  it('archives generated workflows for a surface research no longer holds, and leaves a person’s', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId, userId } = await workspace(db);
        const base = jobboard(versionId, scope.workspaceId);
        const snapshot = {
          ...base,
          company: {
            ...base.company,
            surfaces: [
              { kind: 'sign_up', key: 'jobboard.test/api/members', facts: {} },
            ],
          },
        } as unknown as BrandVaultSnapshot;
        const insert = async (
          capabilityKey: string,
          byPerson: boolean,
          surface: 'sign_up' | 'api' | null = 'sign_up',
        ) => {
          const workflow = await db
            .insertInto('workflows')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              product_key: 'jobboard',
              capability_key: capabilityKey,
              surface,
              title: 'Get started with JobBoard',
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await db
            .insertInto('workflow_versions')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              workflow_id: workflow.id,
              version: 1,
              content: JSON.stringify({
                schemaVersion: 2,
                job: {
                  text: 'get started with JobBoard',
                  outcome: goal.outcome,
                },
                writtenFrom: { kind: byPerson ? 'person' : 'job' },
                steps: [],
                results: [
                  {
                    key: 'r1',
                    title: goal.outcome,
                    confirms: null,
                    signals: [
                      {
                        kind: 'judge',
                        key: 'r1a',
                        templateId: 'job_done',
                        slot: 'outcome',
                      },
                    ],
                  },
                ],
                claimKeys: [],
                seed: [],
              }),
              brand_vault_version_id: versionId,
              product_start: 'sign_up',
              status: 'not_gated',
              basis: byPerson ? null : 'goal_only',
              created_by: byPerson ? userId : null,
            })
            .execute();
          return workflow.id;
        };
        const inUse = await insert('jobboard/getting-started', false);
        const stale = await insert(
          'jobboard/getting-started-jobboard.example/docs/getting-started',
          false,
        );
        const persons = await insert(
          'jobboard/getting-started-jobboard.example/docs/join',
          true,
        );
        // From before workflows had a surface: one whose job now has an API
        // workflow, and one whose job has none on a surface.
        const replaced = await insert(JOB, false, null);
        await insert(JOB, false, 'api');
        const lone = await insert('jobboard/post-a-task', false, null);
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(snapshot),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });
        const settled = await service.moveGettingStarted(scope, versionId);
        expect(settled).toMatchObject({ moved: 0, archived: 2 });
        const rows = await db
          .selectFrom('workflows')
          .select(['id', 'deleted_at'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        const archived = (id: string) =>
          rows.find((row) => row.id === id)?.deleted_at !== null;
        expect([
          archived(inUse),
          archived(stale),
          archived(persons),
          archived(replaced),
          archived(lone),
        ]).toEqual([false, true, false, true, false]);
        // A second run archives nothing more: it settles the same way.
        expect(
          await service.moveGettingStarted(scope, versionId),
        ).toMatchObject({ archived: 0 });
      });
    });
  }, 120_000);

  // Fails if someone stops archiving a generated workflow whose job a full
  // research run dropped (or whose job no longer names its surface), leaves
  // its generated asks running, deletes a
  // person's ask with it, or archives a person's workflow, a job still on
  // its surface, or getting started.
  it('archives generated workflows whose job research dropped, with their generated asks, and leaves a person’s', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const db = runtime.db;
        const { scope, versionId, userId } = await workspace(db);
        // The vault holds "apply to a gig" on the API and MCP server only.
        const snapshot = jobboard(versionId, scope.workspaceId);
        const topic = await db
          .insertInto('topics')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            name: 'jobboard',
            created_by: userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const insert = async (
          capabilityKey: string,
          surface: 'api' | 'website' | 'sign_up',
          byPerson: boolean,
        ) => {
          const workflow = await db
            .insertInto('workflows')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              product_key: 'jobboard',
              capability_key: capabilityKey,
              surface,
              title: 'A job',
              created_by: byPerson ? userId : null,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await db
            .insertInto('workflow_versions')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              workflow_id: workflow.id,
              version: 1,
              content: JSON.stringify({
                schemaVersion: 2,
                job: { text: 'a job', outcome: goal.outcome },
                writtenFrom: { kind: byPerson ? 'person' : 'job' },
                steps: [],
                results: [
                  {
                    key: 'r1',
                    title: goal.outcome,
                    confirms: null,
                    signals: [
                      {
                        kind: 'judge',
                        key: 'r1a',
                        templateId: 'job_done',
                        slot: 'outcome',
                      },
                    ],
                  },
                ],
                claimKeys: [],
                seed: [],
              }),
              brand_vault_version_id: versionId,
              product_start: 'none',
              status: 'not_gated',
              basis: byPerson ? null : 'goal_only',
              created_by: byPerson ? userId : null,
            })
            .execute();
          return workflow.id;
        };
        // A running ask on a workflow: generation's (ranked) or a person's.
        const ask = async (workflowId: string, byPerson: boolean) =>
          (
            await db
              .insertInto('scenarios')
              .values({
                org_id: scope.orgId,
                workspace_id: scope.workspaceId,
                product_key: 'jobboard',
                topic_id: topic.id,
                workflow_id: workflowId,
                kind: 'named',
                rank: byPerson ? null : 1,
                created_by: byPerson ? userId : null,
              })
              .returning('id')
              .executeTakeFirstOrThrow()
          ).id;
        const dropped = await insert('jobboard/post-a-gig', 'api', false);
        const droppedAsk = await ask(dropped, false);
        const personsAsk = await ask(dropped, true);
        const offSurface = await insert(JOB, 'website', false);
        const offSurfaceAsk = await ask(offSurface, false);
        const kept = await insert(JOB, 'api', false);
        const keptAsk = await ask(kept, false);
        const persons = await insert('jobboard/post-a-gig', 'website', true);
        const gettingStarted = await insert(
          'jobboard/getting-started',
          'sign_up',
          false,
        );
        const service = createWorkflowWritingService({
          database: db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(snapshot),
            currentVersionId: () => Promise.resolve(versionId),
          },
          records: { database: db, store, storageProfile: 'records' },
          jobHosts: () => Promise.resolve(['jobboard.test']),
        });

        expect(await service.archiveJobsGone(scope, versionId)).toEqual({
          archived: 2,
          asksArchived: 2,
        });

        const workflows = await db
          .selectFrom('workflows')
          .select(['id', 'deleted_at'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        const archived = (id: string) =>
          workflows.find((row) => row.id === id)?.deleted_at !== null;
        expect([
          archived(dropped),
          archived(offSurface),
          archived(kept),
          archived(persons),
          archived(gettingStarted),
        ]).toEqual([true, true, false, false, false]);
        const asks = await db
          .selectFrom('scenarios')
          .select(['id', 'deleted_at'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        const deleted = (id: string) =>
          asks.find((row) => row.id === id)?.deleted_at !== null;
        expect([
          deleted(droppedAsk),
          deleted(offSurfaceAsk),
          deleted(personsAsk),
          deleted(keptAsk),
        ]).toEqual([true, true, false, false]);
        const facts = await db
          .selectFrom('audit_events')
          .select(['action', 'resource_id', 'metadata'])
          .where('org_id', '=', scope.orgId)
          .where('action', 'in', ['workflow.archived', 'scenario.deleted'])
          .execute();
        expect(facts).toHaveLength(4);
        expect(facts).toEqual(
          expect.arrayContaining([
            ...[droppedAsk, offSurfaceAsk].map((id) => ({
              action: 'scenario.deleted',
              resource_id: id,
              metadata: { workspaceId: scope.workspaceId },
            })),
            ...[dropped, offSurface].map((id) => ({
              action: 'workflow.archived',
              resource_id: id,
              metadata: { workspaceId: scope.workspaceId, jobGone: true },
            })),
          ]),
        );
        // A retried step archives nothing more.
        expect(await service.archiveJobsGone(scope, versionId)).toEqual({
          archived: 0,
          asksArchived: 0,
        });
      });
    });
  }, 120_000);
});
