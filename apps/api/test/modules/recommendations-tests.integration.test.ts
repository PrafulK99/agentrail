import { recommendationTestStartedSchema } from '@agentrail/contracts';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import {
  createRecommendationReadService,
  createRecommendationTestService,
} from '../../src/modules/recommendations/index.js';
import { recommendationRoutes } from '../../src/modules/recommendations/routes.js';
import { createSimulationTestsService } from '../../src/modules/simulation-tests/index.js';
import { auditWriter } from '../../src/audit/audit-writer.js';
import { ConflictError, NotFoundError } from '../../src/errors/index.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { mailerSnapshot } from '../support/brand-vault-snapshots.js';
import {
  chose,
  day,
  ids,
  insertEndedRun,
  insertPair,
  insertMailer,
  insertScenario,
} from '../support/analytics-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  endedRunFingerprints,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
  simulationRunBuilder,
} from '../support/simulation-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

/**
 * Recheck through the recommendation route and service on PostgreSQL:
 * the tests and runs it writes, and the launches it refuses.
 */

const TODAY = new Date('2026-11-16T10:00:00.000Z');
const PAGE = 'https://mailer.test/docs/send-with-nextjs.md';

describe("a recommendation's tests", () => {
  // Fails if someone restores an edit test route or runs Recheck with edit
  // rules, allows an overlapping Recheck,
  // rechecks a muted recommendation, lets a Recheck with no counted run
  // change the status, or launches a Recheck in a workspace deleted while
  // the test was being prepared.
  it('rechecks on the live product and refuses an ineligible launch', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      const vault = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      const topic = await db
        .insertInto('topics')
        .values({
          ...scope,
          name: 'Transactional email',
          created_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workflow = await db
        .insertInto('workflows')
        .values({ ...scope, product_key: 'mailer', title: 'Send an email' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workflowVersion = await db
        .insertInto('workflow_versions')
        .values({
          ...scope,
          workflow_id: workflow.id,
          version: 1,
          content: JSON.stringify({}),
          brand_vault_version_id: vault.id,
          product_start: 'none',
          status: 'ready',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const scenario = await db
        .insertInto('scenarios')
        .values({
          ...scope,
          product_key: 'mailer',
          workflow_id: workflow.id,
          topic_id: topic.id,
          kind: 'not_named',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const version = await db
        .insertInto('scenario_versions')
        .values({
          ...scope,
          scenario_id: scenario.id,
          version: 1,
          ask_text: 'Send a welcome email to new sign-ups from my Next.js app.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('scenario_agent_models')
        .values({ ...scope, scenario_id: scenario.id, agent_model_id: opus.id })
        .execute();
      await db
        .insertInto('simulation_settings')
        .values({ ...scope, cadence: 'daily', samples: 1 })
        .execute();
      // The scheduled run behind the recommendation: its scenario is the ask.
      const evidence = await db
        .insertInto('simulation_runs')
        .values({
          ...simulationRunBuilder({
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            createdBy: graph.user.id,
            agentId: claude.id,
            agentName: claude.name,
            agentImageDigest: claude.image_digest,
            agentModelId: opus.id,
          }).build(),
          ...endedRunFingerprints,
          run_kind: 'scenario',
          scenario_version_id: version.id,
          scenario_kind: 'not_named',
          workflow_version_id: workflowVersion.id,
          brand_vault_version_id: vault.id,
          product_key: 'mailer',
          state: 'ended',
          ending: 'finished',
          ending_cause: 'agent exited 0',
          ended_at: TODAY,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const factId = '019a0000-0000-7000-8000-0000000000f1';
      const lastPass = {
        pairs: [{ agentModelId: opus.id, reached: 2, hit: 2 }],
        daysSeen: 1,
        choices: [],
        choseProduct: [],
        step: null,
        reachedBy: [],
        productName: 'Mailer',
        topic: null,
        request: `GET ${PAGE}`,
        reply: null,
        quote: null,
      };
      const recommendation = await db
        .insertInto('recommendations')
        .values({
          ...scope,
          what_happened: 'blocked',
          place: 'mailer.test/docs/send-with-nextjs',
          stage: 'use',
          surface: 'docs',
          cause: 'wrong_or_stale_content',
          first_seen_at: TODAY,
          last_seen_at: TODAY,
          last_pass: JSON.stringify(lastPass),
          observations: JSON.stringify([
            { runId: evidence.id, seq: null, agentModelId: opus.id },
          ]),
          status_set_by: JSON.stringify({ by: 'pass', runIds: [evidence.id] }),
          edit: JSON.stringify({
            kind: 'content',
            vaultVersionId: vault.id,
            targets: [
              {
                change: 'passages',
                method: 'GET',
                url: PAGE,
                capturedSha256: 'a'.repeat(64),
                passages: [{ before: 'old', after: 'new', factIds: [factId] }],
              },
            ],
            facts: [
              {
                id: factId,
                value: 'Mailer sends from Next.js route handlers',
                sourceUrl: 'https://mailer.test/docs/send-with-nextjs',
                excerpt: null,
              },
            ],
          }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const snapshots: SnapshotReader = {
        currentVersionId: () => Promise.resolve(vault.id),
        readVaultSnapshot: (_scope, versionId) =>
          Promise.resolve(mailerSnapshot(undefined, [], versionId)),
      };
      const tests = createSimulationTestsService({
        database: db,
        snapshots,
        audit: auditWriter,
        timeBudgetSeconds: 1800,
        now: () => TODAY,
      });
      const service = createRecommendationTestService({
        database: db,
        snapshots,
        records: {
          database: db,
          store: undefined as never,
          storageProfile: 'test',
        },
        tests,
        now: () => TODAY,
      });
      const context = memberContextFor(graph);
      const workspaceId = graph.workspace.id;
      const testScope = { orgId: graph.organization.id, workspaceId };
      const endTest = async (testId: string) => {
        await db
          .updateTable('simulation_runs')
          .set({
            ...endedRunFingerprints,
            state: 'ended',
            ending: 'could_not_start',
            ending_cause: 'The runner image could not be pulled.',
            ended_at: TODAY,
          })
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .where('test_id', '=', testId)
          .where('state', '<>', 'ended')
          .execute();
        return tests.workOutResult({ ...testScope, testId });
      };

      const app = Fastify();
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      app.decorate('requireOrganizationMember', (request) => {
        request.organizationContext = context;
        return Promise.resolve();
      });
      app.decorate('requireHumanSession', () => Promise.resolve());
      await app.register(recommendationRoutes, {
        service: createRecommendationReadService({ database: db }),
        tests: service,
      });
      const url = `/v1/workspaces/${workspaceId}/recommendations/${recommendation.id}`;
      const recheck = await (async () => {
        try {
          // The removal must hold even when the engine is configured.
          const retired = await Promise.all([
            app.inject({ method: 'POST', url: `${url}/tests` }),
            app.inject({
              method: 'POST',
              url: `${url}/tests/${recommendation.id}/runs`,
            }),
          ]);
          expect(retired.map(({ statusCode }) => statusCode)).toEqual([
            404, 404,
          ]);
          const response = await app.inject({
            method: 'POST',
            url: `${url}/recheck`,
          });
          expect(response.statusCode, response.body).toBe(202);
          return recommendationTestStartedSchema.parse(response.json());
        } finally {
          await app.close();
        }
      })();
      // Recheck runs on side A only, even with a stored content edit.
      expect(recheck.runs).toBe(1);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select('test_side')
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .where('test_id', '=', recheck.testId)
          .execute(),
      ).toEqual([{ test_side: 'a' }]);
      await expect(
        service.recheck(context, workspaceId, recommendation.id),
      ).rejects.toThrow('A test of this recommendation is still running.');

      // Its only run ended on our side: nothing counted, nothing changes.
      const ended = await endTest(recheck.testId);
      expect(ended).toMatchObject({ twoSided: false });
      if (ended?.recommendationId == null)
        throw new Error("expected the recommendation's Recheck to end");
      expect(
        await service.recheckEnded({
          ...ended,
          recommendationId: ended.recommendationId,
        }),
      ).toBe('no_pair_completed');
      const after = await db
        .selectFrom('recommendations')
        .select('status')
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', recommendation.id)
        .executeTakeFirstOrThrow();
      expect(after.status).toBe('open');
      const stored = await db
        .selectFrom('simulation_tests')
        .select('result')
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', recheck.testId)
        .executeTakeFirstOrThrow();
      expect(stored.result).toMatchObject({
        recheck: { outcome: 'no_pair_completed' },
      });

      // The workspace is deleted while preparing reads the vault: the
      // Recheck launches no test.
      const deletingSnapshots: SnapshotReader = {
        currentVersionId: () => Promise.resolve(vault.id),
        readVaultSnapshot: async (_scope, versionId) => {
          await db
            .updateTable('workspaces')
            .set({ deleted_at: TODAY, deleted_by: graph.user.id })
            .where('org_id', '=', scope.org_id)
            .where('id', '=', workspaceId)
            .execute();
          return mailerSnapshot(undefined, [], versionId);
        },
      };
      const racing = createRecommendationTestService({
        database: db,
        snapshots: deletingSnapshots,
        records: {
          database: db,
          store: undefined as never,
          storageProfile: 'test',
        },
        tests: createSimulationTestsService({
          database: db,
          snapshots: deletingSnapshots,
          audit: auditWriter,
          timeBudgetSeconds: 1800,
          now: () => TODAY,
        }),
        now: () => TODAY,
      });
      await expect(
        racing.recheck(context, workspaceId, recommendation.id),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(
        await db
          .selectFrom('simulation_tests')
          .select('id')
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .where('recommendation_id', '=', recommendation.id)
          .execute(),
      ).toHaveLength(1);
      await db
        .updateTable('workspaces')
        .set({ deleted_at: null, deleted_by: null })
        .where('org_id', '=', scope.org_id)
        .where('id', '=', workspaceId)
        .execute();

      // A muted recommendation is never rechecked.
      await db
        .updateTable('recommendations')
        .set({ status: 'muted', muted_reason: 'Known; fixing next sprint.' })
        .where('org_id', '=', scope.org_id)
        .where('workspace_id', '=', scope.workspace_id)
        .where('id', '=', recommendation.id)
        .execute();
      await expect(
        service.recheck(context, workspaceId, recommendation.id),
      ).rejects.toBeInstanceOf(ConflictError);

      const audited = await db
        .selectFrom('audit_events')
        .select('action')
        .where('org_id', '=', scope.org_id)
        .where('resource_id', '=', recommendation.id)
        .where('action', '=', 'recommendation.test_started')
        .execute();
      expect(audited).toHaveLength(1);
    });
  }, 120_000);
});

it('rejects pre-hit clean Recheck runs and saves a Recheck that still hits', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const scenario = await insertScenario(db, mailer, 'not_named', false);
    const pair = await insertPair(db, 'codex');
    const previous = await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(2),
      usage: null,
      judging: [chose('competitor', 'postmark')],
    });
    const previousHit = {
      runId: previous,
      seq: 30,
      agentModelId: pair.model.id,
    };
    const recommendation = await db
      .insertInto('recommendations')
      .values({
        ...ids(mailer.scope),
        scenario_id: scenario.scenarioId,
        stage: 'choose',
        surface: 'docs',
        what_happened: 'picked_a_competitor',
        place: 'product:mailer',
        truth: JSON.stringify({
          route: 'capability',
          verdict: 'proven',
          capabilityKey: 'send-email',
          vaultVersionId: mailer.brandVaultVersionId,
          scenarioVersionId: scenario.id,
          factIds: [],
        }),
        first_seen_at: day(2),
        last_seen_at: day(2),
        last_pass: JSON.stringify({
          pairs: [],
          daysSeen: 1,
          choices: [],
          choseProduct: [],
          step: null,
          reachedBy: [],
          productName: 'Mailer',
          topic: null,
          request: null,
          reply: null,
          quote: null,
          displayPlace: 'docs.example.com',
        }),
        observations: JSON.stringify([previousHit]),
        status_set_by: JSON.stringify({ by: 'pass', runIds: [previous] }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const setupTest = async (runs: readonly string[], endedAt: Date) => {
      const test = await db
        .insertInto('simulation_tests')
        .values({
          ...ids(mailer.scope),
          recommendation_id: recommendation.id,
          plan: JSON.stringify({
            asks: [scenario.id],
            pairs: [pair.model.id],
            problemPairs: [pair.model.id],
            runsPerSide: runs.length,
          }),
          rules: null,
          result: JSON.stringify({
            overall: null,
            worsePairs: [],
            pairs: [],
            note: '',
            pending: 0,
          }),
          ended_at: endedAt,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .updateTable('simulation_runs')
        .set({ test_id: test.id, test_side: 'a' })
        .where('id', 'in', runs)
        .execute();
      return {
        ...mailer.scope,
        testId: test.id,
        recommendationId: recommendation.id,
        schemaVersion: 1 as const,
        twoSided: false,
        prCheckId: null,
      };
    };

    const clean = await Promise.all(
      [3, 4].map((d) =>
        insertEndedRun(runtime, mailer, {
          pair,
          scenario,
          at: day(d),
          usage: null,
          judging: [chose('workspace_product', 'mailer')],
        }),
      ),
    );
    const cleanTest = await setupTest(clean, day(4));
    const baseSnapshots: SnapshotReader = {
      currentVersionId: () => Promise.resolve(mailer.brandVaultVersionId),
      readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
    };
    const tests = createSimulationTestsService({
      database: db,
      snapshots: baseSnapshots,
      audit: auditWriter,
      timeBudgetSeconds: 1800,
    });
    const records = {
      database: db,
      store: undefined as never,
      storageProfile: 'test' as const,
    };
    const racing = createRecommendationTestService({
      database: db,
      tests,
      records,
      snapshots: {
        ...baseSnapshots,
        readVaultSnapshot: async () => {
          // A scheduled hit lands after the Recheck read its recommendation.
          await db
            .updateTable('recommendations')
            .set({ last_seen_at: day(5) })
            .where('id', '=', recommendation.id)
            .execute();
          return mailerSnapshot();
        },
      },
    });
    expect(await racing.recheckEnded(cleanTest)).toBe('none_reached');

    const laterHit = await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(6),
      usage: null,
      judging: [chose('competitor', 'postmark')],
    });
    const hittingTest = await setupTest([laterHit], day(6));
    const service = createRecommendationTestService({
      database: db,
      tests,
      records,
      snapshots: baseSnapshots,
    });
    expect(await service.recheckEnded(hittingTest)).toBe('still_hit');
    const row = await db
      .selectFrom('recommendations')
      .select(['status', 'last_seen_at', 'observations'])
      .where('id', '=', recommendation.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      status: 'open',
      last_seen_at: day(6),
      observations: [
        previousHit,
        { runId: laterHit, seq: 30, agentModelId: pair.model.id },
      ],
    });

    const read = createRecommendationReadService({ database: db, tests });
    const context = memberContextFor(mailer.graph);
    await db
      .insertInto('scenario_agent_models')
      .values({
        ...ids(mailer.scope),
        scenario_id: scenario.scenarioId,
        agent_model_id: pair.model.id,
      })
      .execute();
    const actions = async () =>
      (await read.get(context, mailer.scope.workspaceId, recommendation.id))
        .actions;
    expect((await actions()).recheck).toBeGreaterThan(0);
    await db
      .updateTable('simulation_agent_models')
      .set({ deleted_at: day(7) })
      .where('id', '=', pair.model.id)
      .execute();
    expect((await actions()).recheck).toBeNull();
  });
});
