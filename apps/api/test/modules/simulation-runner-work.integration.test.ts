import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import {
  createSimulationLeaseSweepFunction,
  LEASE_SWEEP,
} from '../../src/inngest/functions/simulations/lease-sweep.js';
import { createSimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import { countQueuedRuns } from '../../src/modules/simulations/prompt-schedule-repository.js';
import { createRunnerWorkService } from '../../src/modules/simulations/runner-work-service.js';
import { createNoopTelemetry } from '../../src/observability/reporter.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  insertStarter,
  simulationAgentBuilder,
} from '../support/simulation-builders.js';

/**
 * The count the runner machines scale on, against a real database: work a
 * claim would hand out and work a claim holds both want a slot; a run no claim
 * would hand out, and a probe that ended, do not.
 */

const AT = new Date('2026-11-10T10:00:00.000Z');

describe('the work that wants a runner slot', () => {
  it('counts waiting and held runs, builds, probes and inspections, and no run or inspection a claim would leave', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const tenant = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      };
      await insertQueuedRun(runtime.db, { ...tenant, createdAt: AT });
      await insertQueuedRun(runtime.db, { ...tenant, createdAt: AT });
      // One of the two is claimed, so one waits and one is held.
      await createSimulationExecutionService({
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: () => undefined,
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => AT,
      }).claim({ runnerId: 'runner-a', capacity: 1, egressAddress: null });
      // A deleted workspace's run is never dispatched, so it wants no slot.
      const deleted = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
        deletedAt: new Date('2026-11-09T00:00:00.000Z'),
        deletedBy: graph.user.id,
      }).insert(runtime.db);
      await insertQueuedRun(runtime.db, { ...tenant, workspaceId: deleted.id });

      // Only the one starter registered here waits for a build.
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ preparation_state: null })
        .execute();
      await insertStarter(runtime.db);

      await simulationAgentBuilder({ name: 'do-nothing' }).insert(runtime.db);
      await runtime.db
        .insertInto('simulation_install_probes')
        .values(
          (['waiting', 'running', 'ended'] as const).map((state, index) => ({
            cli: 'mailer',
            version: `2.27.${String(index)}`,
            install_command: `npm i -g mailer-cli@2.27.${String(index)}`,
            state,
            ...(state === 'running'
              ? { runner_id: 'runner-a', lease_expires_at: AT }
              : {}),
            ...(state === 'ended'
              ? { ended_at: AT, failure_cause: 'The install failed.' }
              : {}),
          })),
        )
        .execute();

      // A plugin's submission check waiting for a runner wants a slot too.
      const plugin = await runtime.db
        .insertInto('plugins')
        .values({
          org_id: tenant.orgId,
          workspace_id: tenant.workspaceId,
          name: 'Mailer',
          platform: 'claude',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('connector_inspections')
        .values({
          org_id: tenant.orgId,
          workspace_id: tenant.workspaceId,
          plugin_id: plugin.id,
          requested_by: tenant.createdBy,
          platform: 'claude',
          server_url: 'https://mcp.mailer.test/mcp',
        })
        .execute();
      // A deleted workspace's, or a disabled organization's, waiting check
      // is never claimed, so it wants no slot either.
      const disabled = await insertActiveOrganizationGraph(runtime.db);
      await runtime.db
        .updateTable('organizations')
        .set({ status: 'disabled' })
        .where('id', '=', disabled.organization.id)
        .execute();
      for (const scope of [
        { orgId: tenant.orgId, workspaceId: deleted.id, by: graph.user.id },
        {
          orgId: disabled.organization.id,
          workspaceId: disabled.workspace.id,
          by: disabled.user.id,
        },
      ]) {
        const deadPlugin = await runtime.db
          .insertInto('plugins')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            name: 'Mailer',
            platform: 'claude',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await runtime.db
          .insertInto('connector_inspections')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            plugin_id: deadPlugin.id,
            requested_by: scope.by,
            platform: 'claude',
            server_url: 'https://mcp.mailer.test/mcp',
          })
          .execute();
      }

      expect(
        await createRunnerWorkService({
          database: runtime.db,
          now: () => new Date(AT.getTime() + 60_000),
        }).count(),
      ).toEqual({
        waiting: 4,
        running: 2,
        oldestAgeSeconds: 60,
      });
    });
  });

  // Fails if deferred capacity-retry runs (`retry_not_before > now`) inflate
  // worker demand or queue-age alarms, disappear from `countQueuedRuns`, or
  // fail to wake workers via `lease-sweep` once `retry_not_before <= now`
  // after all workers exited.
  it('excludes deferred runs until retry_not_before, keeps them visible to the schedule, and wakes workers via lease sweep once due', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // Clear seeded starter builds so runnerWork.count() reflects only this run.
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ preparation_state: null })
        .execute();
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { run } = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        createdAt: AT,
      });
      const dueAt = new Date(AT.getTime() + 30 * 60_000);
      await runtime.db
        .updateTable('simulation_runs')
        .set({ retry_not_before: dueAt })
        .where('id', '=', run.id)
        .execute();

      let clock = new Date(AT.getTime() + 20 * 60_000);
      const work = createRunnerWorkService({
        database: runtime.db,
        now: () => clock,
      });
      const wakeRunner = vi.fn(() => Promise.resolve());
      const sweep = createSimulationLeaseSweepFunction(
        new Inngest({ id: 'argus-lease-sweep-deferred-test' }),
        {
          work,
          wakeRunner,
          executions: { expireDeadLeases: () => Promise.resolve(0) },
          preparations: { expireDeadLeases: () => Promise.resolve(0) },
          probes: {
            expireDeadLeases: () =>
              Promise.resolve({ ended: 0, unclaimed: [] }),
          },
          inspections: {
            expireDeadLeases: () =>
              Promise.resolve({ silent: [], unclaimed: [] }),
          },
        },
        createNoopTelemetry(),
      );
      const runSweep = () =>
        new InngestTestEngine({ function: sweep }).execute({
          events: [
            {
              name: 'inngest/scheduled.timer',
              data: { cron: LEASE_SWEEP.crontab },
              ts: clock.getTime(),
            },
          ],
        });

      // Before `retry_not_before`: 0 runner demand, 0 age, no wake, but the
      // prompt schedule still sees the deferred run as outstanding work.
      expect(await work.count()).toEqual({
        waiting: 0,
        running: 0,
        oldestAgeSeconds: 0,
      });
      expect(await countQueuedRuns(runtime.db)).toBe(1);
      expect((await runSweep()).error).toBeUndefined();
      expect(wakeRunner).not.toHaveBeenCalled();

      // Once due (30s after `retry_not_before`), even with 0 running workers
      // and 0 expired leases, worker demand sees it with age measured from
      // `retry_not_before` (not `created_at` 30.5m earlier) and sweep wakes!
      clock = new Date(dueAt.getTime() + 30_000);
      expect(await work.count()).toEqual({
        waiting: 1,
        running: 0,
        oldestAgeSeconds: 30,
      });
      expect((await runSweep()).error).toBeUndefined();
      expect(wakeRunner).toHaveBeenCalledTimes(1);
    });
  }, 120_000);
});
