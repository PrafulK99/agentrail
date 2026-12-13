import { describe, expect, it } from 'vitest';

import { auditWriter } from '../../src/audit/audit-writer.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { listUnjudgedRuns } from '../../src/modules/simulation-judging/history-repository.js';
import { createSimulationTestsService } from '../../src/modules/simulation-tests/index.js';
import {
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { mailerSnapshot } from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  endedRunFingerprints,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from '../support/simulation-builders.js';

/**
 * The test engine over a real database: the pairs and runs per side it reads, the
 * runs it launches with their test and side, and the result it writes.
 */

const TODAY = new Date('2026-11-16T10:00:00.000Z');
const ATTRIBUTION = {
  caller: { type: 'system' as const, ref: 'test' },
  authorityUserId: null,
  authenticationMode: 'system' as const,
};

describe('the test engine', () => {
  // Fails if someone launches on pairs the scenario does not run, leaves
  // Codex out, ignores the workspace's runs per side, launches the sides
  // apart rather than interleaved, or ends a test before its runs settle.
  it('launches A and B on every pair of the ask and ends once every run settled', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const codex = await simulationAgentBuilder({ name: 'codex' }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      const sol = await simulationAgentModelBuilder({
        agentId: codex.id,
        model: 'gpt-6.1-sol',
      }).insert(db);
      // A pair the scenario does not run.
      const sonnet = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-sonnet-5-5',
      }).insert(db);

      const user = await userBuilder().insert(db);
      const organization = await organizationBuilder({
        createdBy: user.id,
      }).insert(db);
      const workspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: user.id,
      }).insert(db);
      const scope = { org_id: organization.id, workspace_id: workspace.id };
      const vault = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      const topic = await db
        .insertInto('topics')
        .values({ ...scope, name: 'Transactional email', created_by: user.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workflow = await db
        .insertInto('workflows')
        .values({ ...scope, product_key: 'mailer', title: 'Send an email' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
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
        .execute();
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
        .values(
          [opus.id, sol.id].map((agentModelId) => ({
            ...scope,
            scenario_id: scenario.id,
            agent_model_id: agentModelId,
          })),
        )
        .execute();
      await db
        .insertInto('simulation_settings')
        .values({ ...scope, cadence: 'daily', samples: 2 })
        .execute();
      const recommendation = await db
        .insertInto('recommendations')
        .values({
          ...scope,
          what_happened: 'blocked',
          place: 'POST /emails',
          stage: 'use',
          surface: 'api',
          first_seen_at: TODAY,
          last_seen_at: TODAY,
          last_pass: JSON.stringify({}),
          observations: JSON.stringify([{ runId: version.id, seq: null }]),
          status_set_by: JSON.stringify({ by: 'pass', runIds: [] }),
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
      const testScope = { orgId: organization.id, workspaceId: workspace.id };
      expect(await tests.plannedRuns(testScope, [version.id], true)).toBe(8);

      const prepared = await tests.prepare(testScope, [version.id]);
      const started = await db.transaction().execute((tx) =>
        tests.startTest(tx, prepared, {
          owner: { kind: 'recommendation', id: recommendation.id },
          problemPairs: [opus.id, sonnet.id],
          sideARules: null,
          rules: [
            {
              id: 't1',
              mode: 'apply',
              reach: true,
              kind: 'patch',
              method: 'GET',
              url: 'https://mailer.test/docs/send-with-nextjs.md',
              passages: [{ before: 'old', after: 'new' }],
            },
          ],
          attribution: ATTRIBUTION,
          now: TODAY,
        }),
      );
      expect(started.runs).toBe(8);
      const runs = await db
        .selectFrom('simulation_runs')
        .select(['id', 'agent_model_id', 'test_id', 'test_side'])
        .where('test_id', '=', started.testId)
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      expect(runs.map((run) => run.test_side)).toEqual([
        'a',
        'b',
        'a',
        'b',
        'a',
        'b',
        'a',
        'b',
      ]);
      expect(new Set(runs.map((run) => run.agent_model_id))).toEqual(
        new Set([opus.id, sol.id]),
      );

      const withTest = { ...testScope, testId: started.testId };
      expect(await tests.workOutResult(withTest)).toBeNull();
      const test = await db
        .selectFrom('simulation_tests')
        .select(['plan', 'ended_at'])
        .where('id', '=', started.testId)
        .executeTakeFirstOrThrow();
      expect(test.ended_at).toBeNull();
      // Only a pair the test runs can count as having had the problem.
      expect(test.plan).toMatchObject({
        problemPairs: [opus.id],
        runsPerSide: 2,
      });

      // Every run ended on our side: the test settles, its pairs not tested.
      await db
        .updateTable('simulation_runs')
        .set({
          ...endedRunFingerprints,
          state: 'ended',
          ending: 'could_not_start',
          ending_cause: 'The runner image could not be pulled.',
          ended_at: TODAY,
        })
        .where('test_id', '=', started.testId)
        .execute();
      // Fails if the daily backstop leaves these runs out while their test
      // is open: one lost judging send would hold the test running for good.
      const backstop = async () =>
        new Set(
          (await listUnjudgedRuns(db, 100))
            .map((row) => row.id)
            .filter((id) => runs.some((run) => run.id === id)),
        ).size;
      expect(await backstop()).toBe(8);
      expect(await tests.workOutResult(withTest)).toEqual({
        schemaVersion: 1,
        orgId: organization.id,
        workspaceId: workspace.id,
        testId: started.testId,
        recommendationId: recommendation.id,
        prCheckId: null,
        twoSided: true,
      });
      // Worked out again after it ended: no second event, and the backstop
      // stops sending its runs.
      expect(await tests.workOutResult(withTest)).toBeNull();
      expect(await backstop()).toBe(0);

      // Fails if Add more runs launches the scenario's current agents rather
      // than the test's own: an agent added since would spend runs that never
      // reach the result.
      await db
        .insertInto('scenario_agent_models')
        .values({
          ...scope,
          scenario_id: scenario.id,
          agent_model_id: sonnet.id,
        })
        .execute();
      const again = await tests.prepare(testScope, [version.id]);
      const added = await db.transaction().execute((tx) =>
        tests.addRuns(tx, again, {
          testId: started.testId,
          attribution: ATTRIBUTION,
          now: TODAY,
        }),
      );
      expect(added.runs).toBe(8);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select('id')
          .where('test_id', '=', started.testId)
          .where('agent_model_id', '=', sonnet.id)
          .execute(),
      ).toEqual([]);

      // Fails if someone cancels runs a runner already claimed, or leaves a
      // cancelled run pending: a superseded check's test would kill work in
      // flight, or never end (PR checks D4).
      const claimed = await db
        .selectFrom('simulation_runs')
        .select('id')
        .where('test_id', '=', started.testId)
        .where('state', '=', 'queued')
        .orderBy('id')
        .executeTakeFirstOrThrow();
      await db
        .updateTable('simulation_runs')
        .set({
          state: 'ended',
          ending: 'finished',
          ending_cause: 'finished',
          ended_at: TODAY,
          ...endedRunFingerprints,
        })
        .where('id', '=', claimed.id)
        .execute();
      const cancelled = await tests.cancelTest(withTest);
      expect(cancelled).toHaveLength(7);
      expect(cancelled).not.toContain(claimed.id);
      const endings = await db
        .selectFrom('simulation_runs')
        .select(['id', 'ending'])
        .where('id', 'in', cancelled)
        .execute();
      expect(new Set(endings.map((run) => run.ending))).toEqual(
        new Set(['cancelled']),
      );
    });
  }, 120_000);

  // Fails if someone starts a PR check entry's test on every pair of its
  // scenario (the entry names one agent), queues side A with side B
  // (the base build runs only after a failure), or adds base runs
  // on side B again.
  it("starts a PR check entry's side B on its one pair, then adds side A", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const codex = await simulationAgentBuilder({ name: 'codex' }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      const sol = await simulationAgentModelBuilder({
        agentId: codex.id,
        model: 'gpt-6.1-sol',
      }).insert(db);
      const user = await userBuilder().insert(db);
      const organization = await organizationBuilder({
        createdBy: user.id,
      }).insert(db);
      const workspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: user.id,
      }).insert(db);
      const scope = { org_id: organization.id, workspace_id: workspace.id };
      const vault = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      const topic = await db
        .insertInto('topics')
        .values({ ...scope, name: 'Domains', created_by: user.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workflow = await db
        .insertInto('workflows')
        .values({
          ...scope,
          product_key: 'mailer',
          title: 'Verify a sending domain',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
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
        .execute();
      const scenario = await db
        .insertInto('scenarios')
        .values({
          ...scope,
          product_key: 'mailer',
          workflow_id: workflow.id,
          topic_id: topic.id,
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
          ask_text: 'Verify my sending domain with Mailer.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('scenario_agent_models')
        .values(
          [opus.id, sol.id].map((agentModelId) => ({
            ...scope,
            scenario_id: scenario.id,
            agent_model_id: agentModelId,
          })),
        )
        .execute();
      await db
        .insertInto('simulation_settings')
        .values({ ...scope, cadence: 'daily', samples: 4 })
        .execute();
      const check = await db
        .insertInto('pr_checks')
        .values({
          ...scope,
          repository: 'mailer/mailer-node',
          repository_id: '650221443',
          pr_number: 1193,
          pr_title: 'feat(domains): add forge activation methods',
          head_sha: '1e4377d0000000000000000000000000000000aa',
          base_ref: 'canary',
          base_sha: '71df7e70000000000000000000000000000000cc',
          state: 'testing',
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const tests = createSimulationTestsService({
        database: db,
        snapshots: {
          currentVersionId: () => Promise.resolve(vault.id),
          readVaultSnapshot: (_scope, versionId) =>
            Promise.resolve(mailerSnapshot(undefined, [], versionId)),
        },
        audit: auditWriter,
        timeBudgetSeconds: 1800,
        now: () => TODAY,
      });
      const testScope = { orgId: organization.id, workspaceId: workspace.id };
      const prepared = await tests.prepare(testScope, [version.id]);
      const rule = {
        id: 'tar-b',
        kind: 'route' as const,
        mode: 'apply' as const,
        reach: true,
        host: 'pkg.pr.new',
        pathPrefix: '/mailer@1e4377d',
        to: 'https://pkg.pr.new',
      };
      const started = await db.transaction().execute((tx) =>
        tests.startTest(tx, prepared, {
          owner: { kind: 'pr_check', id: check.id },
          problemPairs: [],
          rules: [rule],
          sideARules: [{ ...rule, id: 'tar-a', pathPrefix: '/mailer@71df7e7' }],
          runsPerSide: 2,
          pairs: [sol.id],
          sides: ['b'],
          attribution: ATTRIBUTION,
          now: TODAY,
        }),
      );
      const runsOf = () =>
        db
          .selectFrom('simulation_runs')
          .select(['agent_model_id', 'test_side'])
          .where('test_id', '=', started.testId)
          .orderBy('created_at')
          .orderBy('id')
          .execute();
      expect(
        (await runsOf()).map((run) => [run.agent_model_id, run.test_side]),
      ).toEqual([
        [sol.id, 'b'],
        [sol.id, 'b'],
      ]);
      await db.transaction().execute((tx) =>
        tests.addRuns(tx, prepared, {
          testId: started.testId,
          sides: ['a'],
          attribution: ATTRIBUTION,
          now: TODAY,
        }),
      );
      expect(
        (await runsOf()).map((run) => [run.agent_model_id, run.test_side]),
      ).toEqual([
        [sol.id, 'b'],
        [sol.id, 'b'],
        [sol.id, 'a'],
        [sol.id, 'a'],
      ]);
    });
  }, 120_000);
});
