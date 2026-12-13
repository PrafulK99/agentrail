import { randomUUID } from 'node:crypto';
import type {
  AgentReadinessResourceMap,
  AgentReadinessScanPage,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  mintReadinessWorkerStamp,
  mintSimulationRunnerStamp,
  SIMULATION_RUNNER_STAMP_HEADER,
} from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createReadinessExecutionService } from '../../src/modules/agent-readiness/execution-service.js';
import { createReadinessScoringService } from '../../src/modules/agent-readiness/scoring-service.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig, ReadinessConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  readinessConfig,
  SCORING_THREAD,
  storeEvidence,
  syntheticEvidence,
  unansweredCheckAnswers,
  undecidedSiteFacts,
  unaskedLookups,
} from '../support/readiness.js';

/**
 * Agent readiness over HTTP against a real migrated database: who may read
 * and change what, the one-active-scan rule as a member meets it, the
 * worker's stamp, and a scored scan read back through every route.
 */

const NOW = new Date('2026-10-05T12:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const RUNNER_SECRET = 'a-runner-secret-long-enough-for-an-hmac-0123';

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

function principalOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'session-readiness-test',
    tokenId: 'token-readiness-test',
    issuedAt: new Date('2026-10-05T11:00:00.000Z'),
    expiresAt: new Date('2026-10-05T13:00:00.000Z'),
  };
}

function buildReadinessApp(
  runtime: DatabaseRuntime,
  readiness: ReadinessConfig,
  as: () => Graph,
) {
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(principalOf(as())),
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  const config: ApiConfig = {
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
      timeBudgetSeconds: 60,
      leaseSeconds: 60,
      maxAttempts: 1,
      runTokenSecret: 'r'.repeat(48),
      runnerSecret: RUNNER_SECRET,
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://gateway.test:3002',
      recordRoot: readiness.evidenceRoot,
      recordStorageProfile: 'local',
    },
    readiness,
  };
  return buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant,
  });
}

/** A scan claimed, stored, reported finished and scored, as the real path does. */
/** The sentence a scored scan's summary step wrote. */
const SUMMARY =
  'The site is strongest in agent discovery, but misses checks for llms.txt.';

async function scoredScan(
  runtime: DatabaseRuntime,
  readiness: ReadinessConfig,
  graph: Graph,
  extraObservations = 0,
  pageBytes = 0,
  homeText = '',
) {
  const scan = await runtime.db
    .insertInto('agent_readiness_scans')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      state: 'waiting',
      trigger: 'scheduled',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const execution = createReadinessExecutionService({
    capturePath: 'worker',
    capturePublisher: { publish: () => Promise.resolve() },
    database: runtime.db,
    endedPublisher: { publish: () => Promise.resolve() },
    publisher: { publish: () => Promise.resolve() },
    now: () => NOW,
  });
  const [assignment] = await execution.claim({
    workerId: 'worker-a',
    capacity: 1,
    claimKey: randomUUID(),
  });
  if (!assignment) throw new Error('nothing was claimed');
  const evidence = await storeEvidence(
    readiness,
    assignment.evidencePrefix,
    syntheticEvidence({
      scanId: scan.id,
      websiteUrl: graph.workspace.website_url,
      extraObservations,
      pageBytes,
      homeText,
    }),
  );
  await execution.report({
    workerId: 'worker-a',
    scanId: scan.id,
    ending: 'finished',
    endingCause: 'the collector covered its scope',
    endedAt: NOW.toISOString(),
    coverage: 'done',
    ran: {
      collectorImage: 'collector@sha256:0',
      collectionVersion: 'synthetic-api-test',
      chromeVersion: null,
    },
    evidence,
  });
  const scoring = createReadinessScoringService({
    database: runtime.db,
    endedPublisher: { publish: () => Promise.resolve() },
    readiness,
    threadUrl: SCORING_THREAD,
    now: () => NOW,
  });
  const scope = {
    owner: 'workspace' as const,
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    scanId: scan.id,
  };
  const outcome = await scoring.score(scope, {
    siteFacts: undecidedSiteFacts(),
    lookups: unaskedLookups(),
    checkAnswers: unansweredCheckAnswers(),
  });
  if (outcome.kind !== 'scored') throw new Error(JSON.stringify(outcome));
  await scoring.record(scope, { ...outcome, summary: SUMMARY, company: null });
  return scan.id;
}

describe('agent readiness routes', () => {
  it('starts one scan per workspace: Scan now while one waits or is being scored returns that scan', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
      });
      const app = await buildReadinessApp(
        runtime,
        await readinessConfig(),
        () => graph,
      );
      const url = `/v1/workspaces/${graph.workspace.id}/agent-readiness/scans`;

      const first = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
      });
      expect(first.statusCode, first.body).toBe(201);
      expect(first.json()).toMatchObject({
        state: 'waiting',
        trigger: 'scan_now',
      });
      const second = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
      });
      expect(second.statusCode).toBe(200);
      expect(second.json<{ id: string }>().id).toBe(
        first.json<{ id: string }>().id,
      );

      // Being scored still holds the workspace's one active place.
      await runtime.db
        .updateTable('agent_readiness_scans')
        .set({
          state: 'scoring',
          worker_id: 'worker-a',
          budget_seconds: 600,
          claimed_at: NOW,
          ending: 'finished',
          ending_cause: 'the collector covered its scope',
          ended_at: NOW,
        })
        .execute();
      const third = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
      });
      expect(third.statusCode).toBe(200);
      expect(third.json<{ id: string }>().id).toBe(
        first.json<{ id: string }>().id,
      );
      await app.close();
    });
  });

  it("answers 404 for another workspace's scan on every scan route", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const readiness = await readinessConfig();
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);
      const scanId = await scoredScan(runtime, readiness, owner);
      const app = await buildReadinessApp(runtime, readiness, () => other);
      const base = `/v1/workspaces/${other.workspace.id}/agent-readiness`;

      for (const [method, url, payload] of [
        ['GET', `${base}/scans/${scanId}`],
        ['GET', `${base}/scans/${scanId}/resource-map`],
        ['GET', `${base}/comparison?from=${scanId}&to=${scanId}`],
        [
          'POST',
          `${base}/scans/${scanId}/fix-prompt`,
          { findingIds: [`${scanId}:0`] },
        ],
      ] as const) {
        const response = await app.inject({
          method,
          url,
          headers: AUTHORIZATION,
          ...(payload ? { payload } : {}),
        });
        expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(
          404,
        );
      }
      // This caller owns the scan but is requesting it through another
      // workspace in the same organization. Fails without the workspace scope.
      const sibling = await workspaceBuilder({
        orgId: owner.organization.id,
        createdBy: owner.user.id,
      }).insert(runtime.db);
      const ownerApp = await buildReadinessApp(runtime, readiness, () => owner);
      const map = await ownerApp.inject({
        method: 'GET',
        url: `/v1/workspaces/${sibling.id}/agent-readiness/scans/${scanId}/resource-map`,
        headers: AUTHORIZATION,
      });
      expect(map.statusCode, map.body).toBe(404);
      await ownerApp.close();
      await app.close();
    });
  });

  it('opens the worker routes to a readiness stamp only, and the simulation routes to a runner stamp only', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const readiness = await readinessConfig();
      const graph = await insertActiveOrganizationGraph(runtime.db);
      // One value for both secrets, the configuration mistake the prefixes
      // exist for.
      const shared = { ...readiness, workerSecret: RUNNER_SECRET };
      const sharedApp = await buildReadinessApp(runtime, shared, () => graph);
      const readinessStamp = mintReadinessWorkerStamp({
        secret: RUNNER_SECRET,
        workerId: 'worker-a',
        issuedAt: new Date(),
      });
      const runnerStamp = mintSimulationRunnerStamp({
        secret: RUNNER_SECRET,
        runnerId: 'runner-a',
        issuedAt: new Date(),
      });
      const call = (path: string, stamp: string) =>
        sharedApp.inject({
          method: 'POST',
          url: path,
          headers: { [SIMULATION_RUNNER_STAMP_HEADER]: stamp },
          payload:
            path === '/internal/agent-readiness/claim'
              ? { workerId: 'worker-a', capacity: 1, claimKey: randomUUID() }
              : { runnerId: 'runner-a', capacity: 1 },
        });

      expect(
        (await call('/internal/agent-readiness/claim', readinessStamp))
          .statusCode,
      ).toBe(200);
      expect(
        (await call('/internal/agent-readiness/claim', runnerStamp)).statusCode,
      ).toBe(401);
      expect(
        (await call('/internal/simulations/claim', readinessStamp)).statusCode,
      ).toBe(401);
      await sharedApp.close();
    });
  });

  it('hands work to a worker deployed before the claim key, which sends none', async () => {
    // Fails if someone makes `claimKey` required: workers still running the
    // previous release would be refused every claim until drained.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const readiness = await readinessConfig();
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scan = await runtime.db
        .insertInto('agent_readiness_scans')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          state: 'waiting',
          trigger: 'scheduled',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const app = await buildReadinessApp(runtime, readiness, () => graph);

      const response = await app.inject({
        method: 'POST',
        url: '/internal/agent-readiness/claim',
        headers: {
          [SIMULATION_RUNNER_STAMP_HEADER]: mintReadinessWorkerStamp({
            secret: readiness.workerSecret,
            workerId: 'worker-a',
            issuedAt: new Date(),
          }),
        },
        payload: { workerId: 'worker-a', capacity: 1 },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        assignments: [{ kind: 'scan', scanId: scan.id }],
      });
      expect(
        await runtime.db
          .selectFrom('agent_readiness_scans')
          .select(['state', 'claim_key'])
          .where('id', '=', scan.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ state: 'running', claim_key: null });
      await app.close();
    });
  });

  it('saves settings as the scan will fetch them, refuses a duplicate, and starts a scan with one audit fact', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const app = await buildReadinessApp(
        runtime,
        await readinessConfig(),
        () => graph,
      );
      const url = `/v1/workspaces/${graph.workspace.id}/agent-readiness/settings`;
      const save = (urls: Array<{ kind: 'docs' | 'app'; url: string }>) =>
        app.inject({
          method: 'PUT',
          url,
          headers: AUTHORIZATION,
          payload: { enabled: true, intervalDays: 3, urls },
        });

      for (const [row, urls] of [
        [
          '21 URLs',
          Array.from({ length: 21 }, (_, i) => ({
            kind: 'docs' as const,
            url: `https://docs.example.test/${String(i)}`,
          })),
        ],
        [
          'the same URL spelled twice',
          [
            { kind: 'docs' as const, url: 'https://Docs.Example.test' },
            { kind: 'app' as const, url: 'https://docs.example.test/' },
          ],
        ],
        [
          "the workspace's website",
          [{ kind: 'docs' as const, url: graph.workspace.website_url }],
        ],
        [
          'a URL over 2048 characters once encoded',
          [
            {
              kind: 'docs' as const,
              url: `https://docs.example.test/${'é'.repeat(1_000)}`,
            },
          ],
        ],
        [
          'a fragment',
          [{ kind: 'docs' as const, url: 'https://docs.example.test/#intro' }],
        ],
        [
          'a password',
          [
            {
              kind: 'app' as const,
              url: 'https://user:secret@app.example.test/',
            },
          ],
        ],
        ['not a URL at all', [{ kind: 'docs' as const, url: 'notaurl' }]],
        [
          'a credential in the query',
          [
            {
              kind: 'app' as const,
              url: 'https://app.example.test/?api_key=abc',
            },
          ],
        ],
      ] as const) {
        const refused = await save([...urls]);
        expect(refused.statusCode, `${row}: ${refused.body}`).toBe(400);
      }
      expect(
        await runtime.db
          .selectFrom('agent_readiness_scans')
          .select('id')
          .execute(),
      ).toEqual([]);

      const saved = await save([
        { kind: 'docs', url: 'https://Docs.Example.test' },
      ]);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json()).toMatchObject({
        enabled: true,
        intervalDays: 3,
        urls: [{ kind: 'docs', url: 'https://docs.example.test/' }],
      });
      expect(
        await runtime.db
          .selectFrom('agent_readiness_scans')
          .select(['trigger', 'requested_by'])
          .execute(),
      ).toEqual([{ trigger: 'settings_saved', requested_by: graph.user.id }]);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('action', '=', 'agent_readiness.settings_saved')
          .execute(),
      ).toHaveLength(1);
      await app.close();
    });
  });

  // Fails if either part of the workspace scan read keeps a previous grade band.
  it('grades historical workspace scan scores at the current boundaries', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const readiness = await readinessConfig();
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const app = await buildReadinessApp(runtime, readiness, () => graph);
      for (const [score, grade] of [
        [89, 'B'],
        [90, 'A'],
        [95, 'A+'],
      ] as const) {
        const { id } = await runtime.db
          .insertInto('agent_readiness_scans')
          .values({
            org_id: graph.organization.id,
            workspace_id: graph.workspace.id,
            state: 'ended',
            trigger: 'scheduled',
            worker_id: 'worker-a',
            claimed_at: NOW,
            budget_seconds: 600,
            ending: 'finished',
            ending_cause: 'the collector finished',
            ended_at: NOW,
            score,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const prefix = `${graph.organization.id}/${graph.workspace.id}/${id}/`;
        await storeEvidence(readiness, prefix, {
          'result.json': JSON.stringify({
            method: 3,
            scanKind: 'website',
            unscored: null,
            score,
            layers: [],
            checks: [],
            findings: [],
            resources: {
              targets: [],
              observations: [],
              resources: [],
              relationships: [],
              graphComplete: true,
              captureInterval: { from: null, to: null },
              pageCoverage: {
                captured: 0,
                complete: 0,
                incomplete: 0,
                rendered: 0,
                wholeSiteTotal: null,
              },
            },
          }),
        });
        const read = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/agent-readiness/scans/${id}`,
          headers: AUTHORIZATION,
        });
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json()).toMatchObject({
          scan: { score, grade },
          result: { score, grade },
        });
      }
      await app.close();
    });
  });

  it('reads a scored scan back: findings by id, evidence, resource map, comparison, fix prompt and skill, and rejects the removed delete route', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const readiness = await readinessConfig();
      const graph = await insertActiveOrganizationGraph(runtime.db);
      // Three 100 KB pages: the file spans several of storage's 64 KiB reads.
      const scanId = await scoredScan(
        runtime,
        readiness,
        graph,
        3,
        100_000,
        '<a href="/page-new">New</a><a href="/page-0#section">Observed</a><a href="/page.pdf">PDF</a>',
      );
      const app = await buildReadinessApp(runtime, readiness, () => graph);
      const base = `/v1/workspaces/${graph.workspace.id}/agent-readiness`;
      const get = (url: string) =>
        app.inject({ method: 'GET', url, headers: AUTHORIZATION });

      const detail = await get(`${base}/scans/${scanId}`);
      expect(detail.statusCode, detail.body).toBe(200);
      const { scan, result } = detail.json<{
        scan: {
          state: string;
          score: number;
          surfaces: Array<{ kind: string; url: string }>;
        };
        result: {
          summary: string | null;
          checks: Array<{ id: string; name: string; fix: unknown[] }>;
          otherChecks: Array<{ id: string; name: string | null }>;
          findings: Array<{
            findingId: string;
            checkId: string;
            outcome: string;
            resourceUrl: string | null;
          }>;
        };
      }>();
      expect(scan.state).toBe('ended');
      // The summary written when the scan was scored, read back as stored.
      // Fails if someone stops passing the stored summary to the detail.
      expect(result.summary).toBe(SUMMARY);
      // Fails if scan detail leaves out the additional qualifying page.
      expect(result).toMatchObject({ pageCoverage: { captured: 4, found: 5 } });
      // A finding about the entry page names the page it judged.
      expect(
        result.findings.find((f) => f.checkId === 'foundation.http')
          ?.resourceUrl,
      ).toBe(scan.surfaces.find((surface) => surface.kind === 'website')?.url);
      // Names, sentences and fix steps come from the engine by id, not from
      // the stored result.
      expect(
        result.checks.find((c) => c.id === 'llms-txt-formatting'),
      ).toMatchObject({
        name: 'llms.txt formatting',
        status: 'couldnt_check',
        detail: 'The scan did not reach what this check reads.',
        fix: [{ reference: 'https://llmstxt.org/' }],
      });
      expect(
        result.otherChecks.find((c) => c.id === 'foundation.llms'),
      ).toMatchObject({ name: 'llms.txt' });
      const failing = result.findings.find((f) => f.outcome !== 'pass');
      if (!failing) throw new Error('the synthetic site passes everything');

      // The last line, read across chunk boundaries.
      const evidence = await get(`${base}/scans/${scanId}/evidence/page-2`);
      expect(evidence.statusCode, evidence.body).toBe(200);
      expect(evidence.json()).toMatchObject({
        id: 'page-2',
        request: { method: 'GET' },
        response: { status: 200 },
      });
      expect(
        (await get(`${base}/scans/${scanId}/evidence/nowhere`)).statusCode,
      ).toBe(404);

      // The map a page at a time: the next page starts where the cursor says.
      type MapPage = {
        items: Array<{ url: string | null; resourceId: string | null }>;
        nextCursor: string | null;
        total: number;
      };
      const first = await get(`${base}/scans/${scanId}/resource-map?limit=2`);
      expect(first.statusCode, first.body).toBe(200);
      const head = first.json<MapPage>();
      if (head.nextCursor === null)
        throw new Error('the synthetic site fits on one page of the map');
      const rest = (
        await get(
          `${base}/scans/${scanId}/resource-map?cursor=${head.nextCursor}`,
        )
      ).json<MapPage>();
      const rows = [...head.items, ...rest.items].map(
        (row) => row.url ?? row.resourceId,
      );
      expect(rows).toHaveLength(head.total);
      expect(new Set(rows).size).toBe(head.total);
      expect(rows).toContain(
        scan.surfaces.find((surface) => surface.kind === 'website')?.url,
      );

      const host = new URL(graph.workspace.website_url).host;
      const filtered = await get(
        `${base}/scans/${scanId}/resource-map?q=PAGE-&host=${host}&fetched=false&limit=1`,
      );
      expect(filtered.statusCode, filtered.body).toBe(200);
      expect(filtered.json<AgentReadinessResourceMap>()).toMatchObject({
        counts: { all: 4, fetched: 3, notFetched: 1 },
        hosts: [{ host, pages: 1, fetched: 0 }],
        total: 1,
        nextCursor: null,
        items: [
          {
            url: new URL('/page-new', graph.workspace.website_url).href,
            fetched: false,
          },
        ],
      });

      const comparison = await get(
        `${base}/comparison?from=${scanId}&to=${scanId}`,
      );
      expect(comparison.json()).toMatchObject({
        targetsDiffer: false,
        appeared: [],
        disappeared: [],
        changed: [],
      });

      const prompt = await app.inject({
        method: 'POST',
        url: `${base}/scans/${scanId}/fix-prompt`,
        headers: AUTHORIZATION,
        payload: { findingIds: [failing.findingId] },
      });
      expect(prompt.statusCode, prompt.body).toBe(200);
      expect(prompt.json<{ prompt: string }>().prompt).toContain(
        `"checkId":"${failing.checkId}"`,
      );

      const skill = await app.inject({
        method: 'POST',
        url: `${base}/scans/${scanId}/skill`,
        headers: AUTHORIZATION,
        payload: { findingIds: [failing.findingId] },
      });
      expect(skill.statusCode).toBe(200);
      expect(skill.rawPayload.subarray(0, 2).toString()).toBe('PK');

      // Fails if the ended-scan delete route is registered again.
      const remove = await app.inject({
        method: 'DELETE',
        url: `${base}/scans/${scanId}`,
        headers: AUTHORIZATION,
      });
      expect(remove.statusCode).toBe(404);
      expect((await get(`${base}/scans/${scanId}`)).statusCode).toBe(200);

      // Simulate a legacy soft deletion to exercise the existing read filters.
      await runtime.db
        .updateTable('agent_readiness_scans')
        .set({ deleted_at: NOW, deleted_by: graph.user.id })
        .where('org_id', '=', graph.organization.id)
        .where('workspace_id', '=', graph.workspace.id)
        .where('id', '=', scanId)
        .execute();
      const running = await runtime.db
        .insertInto('agent_readiness_scans')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          state: 'running',
          trigger: 'scheduled',
          worker_id: 'worker-a',
          budget_seconds: 600,
          claimed_at: NOW,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      expect((await get(`${base}/scans/${scanId}`)).statusCode).toBe(404);
      expect(
        (await get(`${base}/scans`))
          .json<{ items: Array<{ id: string }> }>()
          .items.map((s) => s.id),
      ).toEqual([running.id]);

      // The history pages by number. Fails if the count stops leaving out
      // the deleted scan the rows hide (a total of 4), or the order loses
      // its tie-break on id: scans made in one instant would repeat across
      // pages.
      const ended = await runtime.db
        .insertInto('agent_readiness_scans')
        .values(
          [1, 2].map(() => ({
            org_id: graph.organization.id,
            workspace_id: graph.workspace.id,
            state: 'ended' as const,
            trigger: 'scheduled' as const,
            worker_id: 'worker-a',
            budget_seconds: 600,
            claimed_at: NOW,
            ending: 'failed' as const,
            ending_cause: 'the site did not answer',
            ended_at: NOW,
          })),
        )
        .returning('id')
        .execute();
      await runtime.db
        .updateTable('agent_readiness_scans')
        .set({ created_at: NOW })
        .where('workspace_id', '=', graph.workspace.id)
        .execute();
      const pages = await Promise.all(
        [1, 2, 3, 4].map(async (page) =>
          (
            await get(`${base}/scans?pageSize=1&page=${page}`)
          ).json<AgentReadinessScanPage>(),
        ),
      );
      expect(pages.map((page) => page.total)).toEqual([3, 3, 3, 3]);
      expect(
        new Set(pages.flatMap((page) => page.items.map((s) => s.id))),
      ).toEqual(new Set([running.id, ...ended.map((row) => row.id)]));
      expect(pages[3]?.items).toEqual([]);
      await app.close();
    });
  });
});
