import { describe, expect, it } from 'vitest';

import { auditWriter } from '../../src/audit/audit-writer.js';
import {
  AgentModelNotSelectableError,
  launchRun,
  launchRuns,
} from '../../src/modules/simulations/run-launch.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertWorkflowVersion,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from '../support/simulation-builders.js';

/**
 * `launchRun`, the one function every launcher calls (runtime LLD 13.1): it
 * freezes the agent a run will use and audits the launch, and it refuses a
 * model the catalogue no longer offers.
 */

const NOW = new Date('2026-11-04T10:00:00.000Z');
const SYSTEM = {
  caller: { type: 'system' as const, ref: 'simulation-launch-test' },
  authorityUserId: null,
  authenticationMode: 'system' as const,
};

describe('launching a run', () => {
  it('freezes launch identity and target product independently of later scenario edits', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const agent = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(runtime.db);
      const model = await simulationAgentModelBuilder({
        agentId: agent.id,
        model: 'claude-haiku-5-5',
      }).insert(runtime.db);

      const { runId } = await runtime.db.transaction().execute((transaction) =>
        launchRun(transaction, auditWriter, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          agentModelId: model.id,
          runKind: 'baseline',
          mcpSetting: 'found',
          keyPlacement: null,
          ask: 'Say which tools you have.',
          timeBudgetSeconds: 1800,
          attribution: SYSTEM,
          now: NOW,
        }),
      );

      expect(
        await runtime.db
          .selectFrom('simulation_runs')
          .select([
            'run_kind',
            'agent_name',
            'agent_image_digest',
            'model',
            'prompt_text',
            'mcp_setting',
            'state',
          ])
          .where('id', '=', runId)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        run_kind: 'baseline',
        agent_name: 'claude-code',
        agent_image_digest: agent.image_digest,
        model: 'claude-haiku-5-5',
        prompt_text: 'Say which tools you have.',
        mcp_setting: 'found',
        state: 'queued',
      });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_id'])
          .where('action', '=', 'simulation.run_launched')
          .execute(),
      ).toEqual([{ action: 'simulation.run_launched', resource_id: runId }]);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const links = await insertWorkflowVersion(runtime.db, {
        ...scope,
        content: {},
      });
      const topic = await runtime.db
        .insertInto('topics')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          name: 'Email delivery',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const scenario = await runtime.db
        .insertInto('scenarios')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          topic_id: topic.id,
          product_key: 'mailer',
          kind: 'not_named',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const version = await runtime.db
        .insertInto('scenario_versions')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          scenario_id: scenario.id,
          version: 1,
          ask_text: 'Send an invoice email.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const tag = await runtime.db
        .selectFrom('tags')
        .select('id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('deleted_at', 'is', null)
        .limit(1)
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('scenario_tags')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          scenario_id: scenario.id,
          tag_id: tag.id,
        })
        .execute();
      const launchScenario = () =>
        runtime.db.transaction().execute((transaction) =>
          launchRun(transaction, auditWriter, {
            ...scope,
            agentModelId: model.id,
            runKind: 'scenario',
            scenarioVersionId: version.id,
            brandVaultVersionId: links.brandVaultVersionId,
            mcpSetting: 'found',
            keyPlacement: null,
            timeBudgetSeconds: 1800,
            attribution: SYSTEM,
            now: NOW,
          }),
        );
      const gate = await runtime.db.transaction().execute((transaction) =>
        launchRun(transaction, auditWriter, {
          ...scope,
          agentModelId: model.id,
          runKind: 'gate',
          gateRun: 'known_good',
          workflowVersionId: links.workflowVersionId,
          brandVaultVersionId: links.brandVaultVersionId,
          ask: 'Create a payout.',
          mcpSetting: 'found',
          keyPlacement: null,
          timeBudgetSeconds: 1800,
          attribution: SYSTEM,
          now: NOW,
        }),
      );
      const first = await launchScenario();
      await runtime.db
        .updateTable('scenarios')
        .set({ product_key: 'postmark' })
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('id', '=', scenario.id)
        .execute();
      const second = await launchScenario();
      const frozen = await runtime.db
        .selectFrom('simulation_runs')
        .select(['id', 'product_key'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('id', 'in', [runId, gate.runId, first.runId, second.runId])
        .execute();
      expect(frozen).toEqual(
        expect.arrayContaining([
          { id: runId, product_key: null },
          { id: gate.runId, product_key: 'payouts' },
          { id: first.runId, product_key: 'mailer' },
          { id: second.runId, product_key: 'postmark' },
        ]),
      );

      // Fails if someone breaks the batched launch: every run of one call
      // gets its scenario's tags and its own audit fact; a run with no
      // scenario gets no tag.
      const batch = await runtime.db.transaction().execute((transaction) =>
        launchRuns(
          transaction,
          auditWriter,
          [1, 2].map(() => ({
            ...scope,
            agentModelId: model.id,
            runKind: 'scenario' as const,
            scenarioVersionId: version.id,
            brandVaultVersionId: links.brandVaultVersionId,
            mcpSetting: 'found' as const,
            keyPlacement: null,
            timeBudgetSeconds: 1800,
            attribution: SYSTEM,
            now: NOW,
          })),
        ),
      );
      expect(batch).toHaveLength(2);
      const tagged = await runtime.db
        .selectFrom('simulation_run_tags')
        .select(['run_id', 'tag_id'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .execute();
      expect(tagged).toEqual(
        expect.arrayContaining(
          [first.runId, second.runId, ...batch.map((one) => one.runId)].map(
            (id) => ({ run_id: id, tag_id: tag.id }),
          ),
        ),
      );
      expect(tagged).toHaveLength(4);
      const audited = await runtime.db
        .selectFrom('audit_events')
        .select('resource_id')
        .where('action', '=', 'simulation.run_launched')
        .where(
          'resource_id',
          'in',
          batch.map((one) => one.runId),
        )
        .execute();
      expect(audited).toHaveLength(2);
    });
  });

  it('refuses a model the catalogue retired, by name', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const agent = await simulationAgentBuilder().insert(runtime.db);
      const retired = await simulationAgentModelBuilder({
        agentId: agent.id,
        deletedAt: NOW,
      }).insert(runtime.db);

      await expect(
        runtime.db.transaction().execute((transaction) =>
          launchRun(transaction, auditWriter, {
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            agentModelId: retired.id,
            runKind: 'baseline',
            mcpSetting: 'found',
            keyPlacement: null,
            ask: 'Say which tools you have.',
            timeBudgetSeconds: 1800,
            attribution: SYSTEM,
            now: NOW,
          }),
        ),
      ).rejects.toBeInstanceOf(AgentModelNotSelectableError);
    });
  });

  // Fails if someone writes a launch's runs as one statement again: 2,000
  // runs is over PostgreSQL's 65,535 bind parameters, and the whole test
  // or Recheck would roll back.
  it('launches more runs than one statement can carry, in order', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const agent = await simulationAgentBuilder().insert(runtime.db);
      const model = await simulationAgentModelBuilder({
        agentId: agent.id,
      }).insert(runtime.db);
      const launched = await runtime.db.transaction().execute((transaction) =>
        launchRuns(
          transaction,
          auditWriter,
          Array.from({ length: 2_000 }, (_, index) => ({
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            agentModelId: model.id,
            runKind: 'baseline' as const,
            mcpSetting: 'found' as const,
            keyPlacement: null,
            ask: `Ask ${String(index)}`,
            timeBudgetSeconds: 1800,
            attribution: SYSTEM,
            now: NOW,
          })),
        ),
      );
      expect(launched).toHaveLength(2_000);
      const asks = await runtime.db
        .selectFrom('simulation_runs')
        .select(['id', 'prompt_text'])
        .where('org_id', '=', graph.organization.id)
        .where('workspace_id', '=', graph.workspace.id)
        .execute();
      const askOf = new Map(asks.map((row) => [row.id, row.prompt_text]));
      expect(launched.map((one) => askOf.get(one.runId))).toEqual(
        Array.from({ length: 2_000 }, (_, index) => `Ask ${String(index)}`),
      );
    });
  });
});
