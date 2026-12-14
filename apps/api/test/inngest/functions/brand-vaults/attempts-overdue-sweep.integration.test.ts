import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it } from 'vitest';

import {
  BrandAttemptOverdueError,
  createBrandAttemptsOverdueSweepFunction,
} from '../../../../src/inngest/functions/brand-vaults/attempts-overdue-sweep.js';
import { ATTEMPT_CAUSES } from '../../../../src/modules/brand-vaults/attempts/attempt-service.js';
import type { AttemptScope } from '../../../../src/modules/brand-vaults/attempts/attempt-repository.js';
import type {
  ScheduledJob,
  Telemetry,
  TelemetryContext,
} from '../../../../src/observability/reporter.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import {
  BUDGET_MS,
  MARGIN_SECONDS,
  minutes,
  T0,
  withHarness,
} from '../../../support/brand-attempts.js';

/**
 * The overdue sweep against PostgreSQL: it ends started attempts past their
 * kind's budget and two margins in every workspace, with nothing opened
 * after them, and leaves the rest. The sandboxes are the recording fake.
 */
describe('brand attempts: the overdue sweep', () => {
  // Fails if someone drops the sweep, scopes it to one workspace, ends an
  // attempt still inside its budget or one only waiting on Vercel, or stops
  // waking whoever waits on an attempt it ended: a workspace that opens
  // nothing new would keep a dead attempt running, and a held caller would
  // wait on it for good.
  it('ends an overdue started attempt in a quiet workspace, wakes its waiters and stops its sandbox, and leaves the rest', async () => {
    await withHarness(
      async ({ attempts, scope, clock, rowOf, published, fake, database }) => {
        const open = async (at: AttemptScope, capabilityKey: string) => {
          const opened = await attempts.open(
            at,
            {
              kind: 'job',
              role: 'attemptAgent',
              productKey: 'email',
              capabilityKey,
              surface: 'api',
            },
            'opener-run',
          );
          if (opened.kind !== 'opened') throw new Error('held');
          return opened.attemptId;
        };
        const other = await insertActiveOrganizationGraph(database, {
          userExternalAuthId: 'user_overdue_sweep_other',
          userEmail: 'other@overdue-sweep.test',
        });
        const otherScope = {
          orgId: other.organization.id,
          workspaceId: other.workspace.id,
        };

        // All opened at T0; two started at T0, one in each workspace.
        const silent = await open(scope, 'send-email');
        const inBudget = await open(scope, 'add-domain');
        const waitingOnVercel = await open(scope, 'list-emails');
        const otherSilent = await open(otherScope, 'send-email');
        await attempts.start(scope, silent);
        await attempts.start(otherScope, otherSilent);
        // Started ten minutes later: its deadline is ten minutes later too.
        clock.now = new Date(T0.getTime() + minutes(10));
        await attempts.start(scope, inBudget);

        // Past the first two's deadline, inside the third's; nothing opens.
        clock.now = new Date(
          T0.getTime() + BUDGET_MS + 2 * MARGIN_SECONDS * 1000 + minutes(1),
        );
        const reported: { error: unknown; context: TelemetryContext }[] = [];
        const checkIns: ScheduledJob[] = [];
        const telemetry: Telemetry = {
          captureException: (error, context) => {
            reported.push({ error, context });
          },
          startCheckIn: () => 'check-in',
          checkIn: (job) => {
            checkIns.push(job);
          },
          flush: () => Promise.resolve(true),
        };
        const fn = createBrandAttemptsOverdueSweepFunction(
          new Inngest({ id: 'argus-attempts-overdue-sweep-test' }),
          attempts,
          telemetry,
        );
        const { result } = await new InngestTestEngine({
          function: fn,
        }).execute({
          events: [
            {
              name: 'inngest/scheduled.timer',
              data: { cron: '*/15 * * * *' },
            },
          ],
        });

        expect(result).toEqual({ ended: 2 });
        expect((await rowOf(silent)).failure_cause).toBe(
          ATTEMPT_CAUSES.overdue,
        );
        expect(
          (await attempts.find(otherScope, otherSilent)).failure_cause,
        ).toBe(ATTEMPT_CAUSES.overdue);
        expect((await rowOf(inBudget)).ended_at).toBeNull();
        expect((await rowOf(waitingOnVercel)).ended_at).toBeNull();
        expect(published.map(({ data }) => data.attemptId).sort()).toEqual(
          [silent, otherSilent].sort(),
        );
        expect([...fake.stops].sort()).toEqual([silent, otherSilent].sort());
        expect(reported).toHaveLength(2);
        for (const { error } of reported)
          expect(error).toBeInstanceOf(BrandAttemptOverdueError);
        expect(
          reported.map(({ context }) => context.workspaceId).sort(),
        ).toEqual([scope.workspaceId, otherScope.workspaceId].sort());
        expect(checkIns).toHaveLength(1);
      },
    );
  });
});
