import { unlimitedExecutionQuota } from '../../src/modules/simulations/execution-quota.js';
import {
  sql,
  type DatabaseExecutor,
  type WorkflowVersionStatus,
} from '@agentrail/db';
import { describe, expect, it, vi } from 'vitest';

import { auditWriter } from '../../src/audit/audit-writer.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { countScheduledPairs } from '../../src/modules/simulations/prompt-schedule-repository.js';
import { createSimulationPromptScheduleService } from '../../src/modules/simulations/prompt-schedule-service.js';
import { organizationLimitQuota } from '../support/quota.js';
import { launchRun } from '../../src/modules/simulations/run-launch.js';
import {
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import {
  CONTEXT_DEV,
  contextDevSnapshot,
  MAILER,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  insertStarter,
  markStarterBuilt,
  seededStarter,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from '../support/simulation-builders.js';

/**
 * The schedule over a real database: which (scenario, agent model) pairs it
 * finds due, and what the run it launches links to.
 *
 * Driven through the service rather than Inngest: what Inngest adds is the
 * clock and the retry, and a retry is only safe because a launched pair is no
 * longer due.
 */

const TODAY = new Date('2026-11-04T10:00:00.000Z');

/** A live test key on Mailer's API, as a person saves one. */
async function holdMailerKey(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string; userId: string },
) {
  const api = await executor
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'api',
      key: 'api.mailer.test',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('simulation_test_credentials')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      surface_entity_id: api.id,
      kind: 'api_key',
      secret: 'cipher',
      created_by: scope.userId,
    })
    .execute();
}

/**
 * Mailer's vault with the variable its key goes in, linked to its API.
 * Synthetic: Mailer's docs name `MAILER_API_KEY`, but no captured first fill
 * holds the fact yet.
 */
function mailerWithKey(versionId: string) {
  return mailerSnapshot(
    [
      ...mailerFacts(),
      vaultFact(
        vaultFactId(0x30),
        MAILER.sdk,
        'key_variable',
        { name: 'MAILER_API_KEY' },
        MAILER.api,
      ),
    ],
    [],
    versionId,
  );
}

/**
 * Mailer's workspace: an organization of its own, its onboarding at `step`,
 * two vault versions (the workflow's, and a newer current one), a workflow on
 * the older one with a version at `status`, and one scenario with two
 * versions narrowed to `agentModelId`.
 */
async function mailerWorkspace(
  executor: DatabaseExecutor,
  input: {
    agentModelId: string;
    step: 'generating' | 'done';
    status: WorkflowVersionStatus;
    orgStatus?: 'active' | 'disabled';
    existingOrganization?: { orgId: string; userId: string };
  },
) {
  const user = input.existingOrganization
    ? { id: input.existingOrganization.userId }
    : await userBuilder().insert(executor);
  const organization = input.existingOrganization
    ? { id: input.existingOrganization.orgId }
    : await organizationBuilder({
        createdBy: user.id,
        status: input.orgStatus ?? 'active',
      }).insert(executor);
  const workspace = await workspaceBuilder({
    orgId: organization.id,
    createdBy: user.id,
  }).insert(executor);
  const scope = { org_id: organization.id, workspace_id: workspace.id };
  await executor
    .insertInto('onboarding')
    .values({ ...scope, step: input.step, started_by: user.id })
    .execute();
  const topic = await executor
    .insertInto('topics')
    .values({ ...scope, name: 'Transactional email', created_by: user.id })
    .returning('id')
    .executeTakeFirstOrThrow();
  const proven = await executor
    .insertInto('brand_vault_versions')
    .values(scope)
    .returning('id')
    .executeTakeFirstOrThrow();
  const current = await executor
    .insertInto('brand_vault_versions')
    .values(scope)
    .returning('id')
    .executeTakeFirstOrThrow();
  const workflow = await executor
    .insertInto('workflows')
    .values({ ...scope, product_key: 'mailer', title: 'Send an email' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const workflowVersion = await executor
    .insertInto('workflow_versions')
    .values({
      ...scope,
      workflow_id: workflow.id,
      version: 1,
      content: JSON.stringify({}),
      brand_vault_version_id: proven.id,
      product_start: 'none',
      status: input.status,
      ...(input.status === 'needs_attention'
        ? { attention_reason: 'gate_failed', status_reason: 'Gate failed.' }
        : {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const scenario = await executor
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
  const [, latest] = await executor
    .insertInto('scenario_versions')
    .values(
      [1, 2].map((version) => ({
        ...scope,
        scenario_id: scenario.id,
        version,
        ask_text: 'Send a welcome email to new sign-ups from my Next.js app.',
      })),
    )
    .returning('id')
    .execute();
  await executor
    .insertInto('scenario_agent_models')
    .values({
      ...scope,
      scenario_id: scenario.id,
      agent_model_id: input.agentModelId,
    })
    .execute();
  return {
    userId: user.id,
    orgId: organization.id,
    workspaceId: workspace.id,
    currentVaultVersionId: current.id,
    workflowVersionId: workflowVersion.id,
    latestScenarioVersionId: latest?.id,
  };
}

describe('the schedule', () => {
  // Fails if quota is checked per workspace, the allocation lets the first
  // workspace take both slots, or quota exhaustion is treated as a job error.
  it('shares the last monthly slots across workspaces of the same organization', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const db = runtime.db;
        const claude = await simulationAgentBuilder({
          name: 'claude-code',
        }).insert(db);
        const sonnet = await simulationAgentModelBuilder({
          agentId: claude.id,
        }).insert(db);
        const spec = {
          agentModelId: sonnet.id,
          step: 'done',
          status: 'ready',
        } as const;
        const first = await mailerWorkspace(db, spec);
        const second = await mailerWorkspace(db, {
          ...spec,
          existingOrganization: first,
        });
        let allowance = 2;
        await db
          .insertInto('simulation_settings')
          .values(
            [first, second].map(({ orgId, workspaceId }) => ({
              org_id: orgId,
              workspace_id: workspaceId,
              cadence: 'daily' as const,
              samples: 2,
            })),
          )
          .execute();
        const vaults = new Map([
          [first.workspaceId, first.currentVaultVersionId],
          [second.workspaceId, second.currentVaultVersionId],
        ]);
        const failures: Error[] = [];
        const schedule = createSimulationPromptScheduleService({
          database: db,
          quota: organizationLimitQuota((id) =>
            id === first.orgId ? allowance : null,
          ),
          snapshots: {
            currentVersionId: ({ workspaceId }) =>
              Promise.resolve(vaults.get(workspaceId)),
            readVaultSnapshot: (_scope, versionId) =>
              Promise.resolve(mailerWithKey(versionId)),
          },
          timeBudgetSeconds: 1800,
          now: () => TODAY,
          reportFailure: (error) => failures.push(error),
        });
        expect(await schedule.launchDue()).toBe(2);
        expect(await schedule.launchDue()).toBe(0);
        const runs = await db
          .selectFrom('simulation_runs')
          .select('workspace_id')
          .where('org_id', '=', first.orgId)
          .execute();
        expect(runs.map((run) => run.workspace_id).sort()).toEqual(
          [first.workspaceId, second.workspaceId].sort(),
        );
        allowance = 3;
        expect(failures).toEqual([]);

        // This fails if the scheduler drops the organization lock. Each tick
        // can read only its own workspace's vault, so their workspace locks
        // are distinct. Keep the first run uncommitted as the other tick tries
        // to claim the same slot.
        const inserted = Promise.withResolvers<void>();
        const commit = Promise.withResolvers<void>();
        const tickFor = (workspace: typeof first, audit = auditWriter) =>
          createSimulationPromptScheduleService({
            database: db,
            quota: organizationLimitQuota((id) =>
              id === first.orgId ? allowance : null,
            ),
            audit,
            snapshots: {
              currentVersionId: ({ workspaceId }) =>
                Promise.resolve(
                  workspaceId === workspace.workspaceId
                    ? workspace.currentVaultVersionId
                    : undefined,
                ),
              readVaultSnapshot: (_scope, versionId) =>
                Promise.resolve(mailerWithKey(versionId)),
            },
            timeBudgetSeconds: 1800,
            now: () => TODAY,
            reportFailure: (error) => failures.push(error),
          }).launchDue();
        const firstTick = tickFor(first, {
          ...auditWriter,
          async appendMany(tx, facts) {
            await auditWriter.appendMany(tx, facts);
            inserted.resolve();
            await commit.promise;
          },
        });
        let secondTick: Promise<number> | undefined;
        let launched: [number, number | undefined];
        try {
          await Promise.race([inserted.promise, firstTick]);
          let secondFinished = false;
          secondTick = tickFor(second).finally(() => {
            secondFinished = true;
          });
          await vi.waitFor(async () => {
            if (secondFinished) return;
            const { rows } = await sql`
            select 1 from pg_locks
            where locktype = 'advisory' and not granted
              and database = (select oid from pg_database where datname = current_database())
          `.execute(db);
            expect(rows).toHaveLength(1);
          });
        } finally {
          commit.resolve();
          launched = await Promise.all([firstTick, secondTick]);
        }
        expect(launched).toEqual([1, 0]);
        expect(
          await db
            .selectFrom('simulation_runs')
            .select('id')
            .where('org_id', '=', first.orgId)
            .where('workspace_id', 'in', [
              first.workspaceId,
              second.workspaceId,
            ])
            .execute(),
        ).toHaveLength(runs.length + 1);
      },
      { maxConnections: 3 },
    );
  });

  it('launches a scenario with a version in use whatever the onboarding step, and nothing without one, suspended or paused', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);

      // Still generating, with one ready workflow version: due.
      const generating = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'generating',
        status: 'ready',
      });
      // Its workflow version still gating, so that is its version in use:
      // due (workflows LLD D11). Fails if someone puts the ready-only join
      // back.
      const gating = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'gating',
      });
      // Only the first holds a key on Mailer's API; the second is a company
      // we could not get into. Fails if someone gives a run a key its
      // workspace never got (checkpoint 5: every claim then failed for want
      // of it), or withholds one it holds.
      await holdMailerKey(db, generating);
      // Its only workflow version superseded: no version in use, not due.
      await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'superseded',
      });
      // Ready, but its organization is suspended: not due.
      await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
        orgStatus: 'disabled',
      });
      // Ready, but an operator paused its schedule: not due. Fails if
      // someone drops the pause from the due query.
      const paused = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      await db
        .updateTable('workspaces')
        .set({ simulation_schedule_paused_at: TODAY })
        .where('id', '=', paused.workspaceId)
        .execute();

      const currentOf = new Map([
        [generating.workspaceId, generating.currentVaultVersionId],
        [gating.workspaceId, gating.currentVaultVersionId],
        [paused.workspaceId, paused.currentVaultVersionId],
      ]);
      const snapshots: SnapshotReader = {
        currentVersionId: (scope) =>
          Promise.resolve(currentOf.get(scope.workspaceId)),
        readVaultSnapshot: (_scope, versionId) =>
          Promise.resolve(mailerWithKey(versionId)),
      };
      const failures: Error[] = [];
      const schedule = createSimulationPromptScheduleService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots,
        timeBudgetSeconds: 1800,
        reportFailure: (error) => failures.push(error),
        now: () => TODAY,
      });

      expect(await schedule.launchDue()).toBe(2);
      expect(failures).toEqual([]);
      const runs = await db
        .selectFrom('simulation_runs')
        .select([
          'workspace_id',
          'run_kind',
          'product_key',
          'scenario_version_id',
          'workflow_version_id',
          'brand_vault_version_id',
          'mcp_setting',
          'key_placement',
        ])
        .execute();
      expect(runs).toHaveLength(2);
      expect(runs).toEqual(
        expect.arrayContaining([
          {
            workspace_id: generating.workspaceId,
            run_kind: 'scenario',
            product_key: 'mailer',
            scenario_version_id: generating.latestScenarioVersionId,
            workflow_version_id: generating.workflowVersionId,
            // The workspace's current version, not the one the gates proved.
            brand_vault_version_id: generating.currentVaultVersionId,
            mcp_setting: 'found',
            // Mailer's API takes a Bearer key, which the proxy swaps in.
            key_placement: 'proxy_swap',
          },
          {
            workspace_id: gating.workspaceId,
            run_kind: 'scenario',
            product_key: 'mailer',
            scenario_version_id: gating.latestScenarioVersionId,
            workflow_version_id: gating.workflowVersionId,
            brand_vault_version_id: gating.currentVaultVersionId,
            mcp_setting: 'found',
            // No key held, so none given.
            key_placement: null,
          },
        ]),
      );

      // A second tick the same day finds nothing: launching was the record.
      expect(await schedule.launchDue()).toBe(0);
    });
  }, 120_000);

  // Fails if someone counts a run with the MCP server preinstalled toward the
  // samples: a person's run now that preinstalls it would use up the
  // period's one sample, and the schedule would run no found run that day.
  it("launches the period's found run beside a run that preinstalled the MCP server", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      const mailer = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      const scenarioVersionId = mailer.latestScenarioVersionId;
      if (scenarioVersionId === undefined)
        throw new Error('expected the scenario to have a latest version');
      // Today, on the scenario's agent model, with its MCP server preinstalled.
      await db.transaction().execute((transaction) =>
        launchRun(transaction, auditWriter, {
          orgId: mailer.orgId,
          workspaceId: mailer.workspaceId,
          agentModelId: opus.id,
          runKind: 'scenario',
          workflowVersionId: mailer.workflowVersionId,
          scenarioVersionId,
          brandVaultVersionId: mailer.currentVaultVersionId,
          mcpSetting: 'preinstalled',
          keyPlacement: 'proxy_swap',
          timeBudgetSeconds: 1800,
          attribution: {
            caller: { type: 'system', ref: 'simulation-schedule-test' },
            authorityUserId: null,
            authenticationMode: 'system',
          },
          now: TODAY,
        }),
      );
      const schedule = createSimulationPromptScheduleService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: {
          currentVersionId: () => Promise.resolve(mailer.currentVaultVersionId),
          readVaultSnapshot: (_scope, versionId) =>
            Promise.resolve(mailerWithKey(versionId)),
        },
        timeBudgetSeconds: 1800,
        reportFailure: (error) => {
          throw error;
        },
        now: () => TODAY,
      });

      // The workspace's one sample is still due, and is found.
      expect(await schedule.launchDue()).toBe(1);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select('mcp_setting')
          .orderBy('created_at')
          .orderBy('mcp_setting')
          .execute(),
      ).toEqual([{ mcp_setting: 'found' }, { mcp_setting: 'preinstalled' }]);
    });
  }, 120_000);

  // Fails if someone launches a scenario with no workflow on no repository
  // again: a head-to-head's agent would start in an empty directory, unlike
  // every developer who asks it.
  it("launches a head-to-head on the starter its product's languages pick, with no workflow version or key", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      // Its only workflow version is superseded, so the linked scenario is
      // not due; the topic's head-to-head beside it has no workflow at all.
      const mailer = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'superseded',
      });
      const scope = { org_id: mailer.orgId, workspace_id: mailer.workspaceId };
      const topic = await db
        .selectFrom('topics')
        .select('id')
        .where('workspace_id', '=', mailer.workspaceId)
        .executeTakeFirstOrThrow();
      // The registry's TypeScript starter and a Python one, both built.
      const nextjs = await seededStarter(db);
      await markStarterBuilt(db, { id: nextjs.id });
      await db
        .updateTable('simulation_starter_repositories')
        .set({ tags: ['TypeScript', 'JavaScript', 'Node.js', 'Node'] })
        .where('id', '=', nextjs.id)
        .execute();
      const django = await insertStarter(db, 'django');
      await markStarterBuilt(db, { id: django.id });
      await db
        .updateTable('simulation_starter_repositories')
        .set({ tags: ['Python'] })
        .where('id', '=', django.id)
        .execute();
      // context.dev's head-to-head: its product lists TypeScript, then Python.
      const unlinked = await db
        .insertInto('scenarios')
        .values({
          ...scope,
          product_key: CONTEXT_DEV.product.key,
          topic_id: topic.id,
          kind: 'head_to_head',
          competitor_key: 'firecrawl.test',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const version = await db
        .insertInto('scenario_versions')
        .values({
          ...scope,
          scenario_id: unlinked.id,
          version: 1,
          ask_text: 'context.dev or Firecrawl to scrape pages as Markdown?',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('scenario_agent_models')
        .values({
          ...scope,
          scenario_id: unlinked.id,
          agent_model_id: opus.id,
        })
        .execute();

      const schedule = createSimulationPromptScheduleService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: {
          currentVersionId: () => Promise.resolve(mailer.currentVaultVersionId),
          readVaultSnapshot: () => Promise.resolve(contextDevSnapshot()),
        },
        timeBudgetSeconds: 1800,
        reportFailure: (error) => {
          throw error;
        },
        now: () => TODAY,
      });

      expect(await schedule.launchDue()).toBe(1);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select([
            'scenario_version_id',
            'workflow_version_id',
            'brand_vault_version_id',
            'key_placement',
            'starter_repository_id',
            'repository_url',
          ])
          .execute(),
      ).toEqual([
        {
          scenario_version_id: version.id,
          workflow_version_id: null,
          brand_vault_version_id: mailer.currentVaultVersionId,
          key_placement: null,
          starter_repository_id: nextjs.id,
          repository_url: nextjs.url,
        },
      ]);
    });
  }, 120_000);

  // Fails if someone launches with the key placement read before the lock
  // for a pair whose workflow an Admin removed since: the run would hold a
  // key and no workflow version, which no assignment can be built from.
  it('gives no key to a pair whose workflow was removed before the lock', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      const mailer = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      // Left with no workflow, the scenario starts from a built starter.
      await markStarterBuilt(db, { id: (await seededStarter(db)).id });

      const schedule = createSimulationPromptScheduleService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: {
          currentVersionId: () => Promise.resolve(mailer.currentVaultVersionId),
          // The vault is read after the due pairs and before the lock, the
          // moment an Admin's edit can land between them.
          readVaultSnapshot: async (_scope, versionId) => {
            await db
              .updateTable('scenarios')
              .set({ workflow_id: null })
              .where('workspace_id', '=', mailer.workspaceId)
              .execute();
            return mailerWithKey(versionId);
          },
        },
        timeBudgetSeconds: 1800,
        reportFailure: (error) => {
          throw error;
        },
        now: () => TODAY,
      });

      expect(await schedule.launchDue()).toBe(1);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select(['workflow_version_id', 'key_placement'])
          .execute(),
      ).toEqual([{ workflow_version_id: null, key_placement: null }]);
    });
  }, 120_000);

  // Fails if someone counts gate runs toward the sixteen again: a new
  // workspace's twelve gate runs left 8 of the 18:30 tick's room on
  // 2026-11-09, and the runner then sat idle with scenarios due.
  it('tops the queue up whatever gate runs wait', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      const mailer = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      const other = mailer;
      for (let queued = 0; queued < 16; queued += 1) {
        const { run } = await insertQueuedRun(db, {
          orgId: other.orgId,
          workspaceId: other.workspaceId,
          createdBy: other.userId,
          createdAt: TODAY,
        });
        await db
          .updateTable('simulation_runs')
          .set({
            run_kind: 'gate',
            gate_run: 'known_good',
            product_key: 'mailer',
            workflow_version_id: other.workflowVersionId,
            brand_vault_version_id: other.currentVaultVersionId,
          })
          .where('id', '=', run.id)
          .execute();
      }
      const schedule = createSimulationPromptScheduleService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: {
          currentVersionId: (scope) =>
            Promise.resolve(
              scope.workspaceId === mailer.workspaceId
                ? mailer.currentVaultVersionId
                : other.currentVaultVersionId,
            ),
          readVaultSnapshot: (_scope, versionId) =>
            Promise.resolve(mailerWithKey(versionId)),
        },
        timeBudgetSeconds: 1800,
        reportFailure: (error) => {
          throw error;
        },
        now: () => TODAY,
      });

      expect(await schedule.launchDue()).toBe(1);
    });
  }, 120_000);

  it('leaves out a workspace whose vault will not read, without it holding the room of the others', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);
      // Its scenario is older, so it is read first.
      const broken = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      const healthy = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      // Fifteen runs already queued: room for one more this tick.
      for (let queued = 0; queued < 15; queued += 1) {
        await insertQueuedRun(db, {
          orgId: healthy.orgId,
          workspaceId: healthy.workspaceId,
          createdBy: healthy.userId,
        });
      }

      const currentOf = new Map([
        [broken.workspaceId, broken.currentVaultVersionId],
        [healthy.workspaceId, healthy.currentVaultVersionId],
      ]);
      const snapshots: SnapshotReader = {
        currentVersionId: (scope) =>
          Promise.resolve(currentOf.get(scope.workspaceId)),
        readVaultSnapshot: (scope, versionId) =>
          scope.workspaceId === broken.workspaceId
            ? Promise.reject(new Error('NoSuchKey'))
            : Promise.resolve(mailerWithKey(versionId)),
      };
      const failures: Error[] = [];
      const schedule = createSimulationPromptScheduleService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots,
        timeBudgetSeconds: 1800,
        reportFailure: (error) => failures.push(error),
        now: () => TODAY,
      });

      expect(await schedule.launchDue()).toBe(1);
      expect(failures.map(({ name }) => name)).toEqual([
        'ScheduledLaunchError',
      ]);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select('workspace_id')
          .where('run_kind', '=', 'scenario')
          .execute(),
      ).toEqual([{ workspace_id: healthy.workspaceId }]);
    });
  }, 120_000);
});

describe("a workspace's scheduled pairs", () => {
  // Fails if someone drops the workspace filter (another workspace's pairs
  // would price this one's schedule card).
  it('counts the scenarios the schedule runs on each agent model there, and nowhere else', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const claude = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(db);
      const opus = await simulationAgentModelBuilder({
        agentId: claude.id,
        model: 'claude-opus-5-5',
      }).insert(db);

      const mailer = await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });
      // Another organization's ready scenario on the same agent model.
      await mailerWorkspace(db, {
        agentModelId: opus.id,
        step: 'done',
        status: 'ready',
      });

      expect(
        await countScheduledPairs(db, {
          orgId: mailer.orgId,
          workspaceId: mailer.workspaceId,
        }),
      ).toEqual([
        {
          agent_model_id: opus.id,
          agent: 'claude-code',
          model: 'claude-opus-5-5',
          scenarios: 1,
        },
      ]);
    });
  });
});
