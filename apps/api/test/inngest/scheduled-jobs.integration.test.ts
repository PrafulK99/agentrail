import { InngestTestEngine } from '@inngest/test';
import type { BlobStore } from '@agentrail/blob-storage';
import { Inngest, type InngestFunction } from 'inngest';
import { describe, expect, it } from 'vitest';

import { createModelRouter } from '../../src/adapters/models/router.js';
import {
  createAgentJourneyFunctions,
  createAgentReadinessFunctions,
  createAuthTenantFunctions,
  createBrandVaultFunctions,
  createNotificationFunctions,
  createSdkSetupFunctions,
  createSimulationFunctions,
  createSimulationJudgingFunctions,
} from '../../src/inngest/functions/index.js';
import type { AgentJourneyServices } from '../../src/modules/agent-journeys/index.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../src/observability/reporter.js';
import type { BrandVaultModels } from '../../src/ports/brand-vault-model.js';
import type { GithubSdkSetup } from '../../src/ports/integration-vendor.js';
import { SDK_SETUP_CAPS } from '../../src/modules/sdk-setup/index.js';
import { unlimitedExecutionQuota } from '../../src/modules/simulations/execution-quota.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { readinessConfig } from '../support/readiness.js';

const NOW = new Date('2026-08-16T12:00:00.000Z');

interface Registered {
  readonly opts: {
    readonly id: string;
    readonly triggers?: readonly { readonly cron?: string }[];
  };
}

describe('scheduled jobs', () => {
  // Fails if someone adds a scheduled job that never checks in with Sentry,
  // gives a job a schedule its monitor does not share, or checks in only at
  // the end again: Sentry would wait on the wrong clock, never notice the
  // job stopped, or call a run that started on time but waited for its turn
  // or retried a step a missed check-in (2026-12-08 and 2026-12-13).
  it('check in with their own monitor and crontab when a run starts and when it ends', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // Reconciliation reads its checkpoint, which an environment's first
      // deploy writes.
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-08-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-08-01T00:00:00.000Z'),
          version: '0',
        })
        .execute();
      const starts: ScheduledJob[] = [];
      const checkIns: { job: ScheduledJob; checkInId: string }[] = [];
      const telemetry: Telemetry = {
        captureException: () => undefined,
        startCheckIn: (job) => {
          starts.push(job);
          return `check-in-${String(starts.length)}`;
        },
        checkIn: (job, checkInId) => {
          checkIns.push({ job, checkInId });
        },
        flush: () => Promise.resolve(true),
      };
      const inngest = new Inngest({ id: 'argus-scheduled-jobs-test' });
      const database = runtime.db;
      const now = () => NOW;
      const registry: InngestFunction.Like[] = [
        ...createAuthTenantFunctions({
          inngest,
          database,
          externalAuth: createExternalAuthStub({
            listEvents: () => Promise.resolve({ events: [], after: null }),
          }),
          mirror: {
            identityMirror: createExternalAuthStub({
              listEvents: () => Promise.resolve({ events: [], after: null }),
            }),
            authEventService: {
              projectEvent: () => Promise.resolve({ result: 'duplicate' }),
            },
          },
          telemetry,
          agentInbox: {
            addressOf: (id: string) =>
              `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
          },
          now,
        }),
        ...createSimulationFunctions({
          // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
          judging: { request: () => Promise.resolve() },
          testCredentialKey: Buffer.alloc(32, 7),
          inngest,
          database,
          telemetry,
          reportFailure: () => undefined,
          leaseSeconds: 60,
          maxAttempts: 3,
          runTokenSecret: 'a-run-token-secret-long-enough-0123456789',
          gatewayBaseUrl: 'http://127.0.0.1:1',
          // The schedule reads a snapshot only for a due scenario; none here.
          snapshots: {} as SnapshotReader,
          timeBudgetSeconds: 600,
          quota: unlimitedExecutionQuota,
          now,
        }),
        // The backstop sends unjudged runs; none here, so no snapshot is read.
        ...createSimulationJudgingFunctions({
          inngest,
          database,
          telemetry,
          store: undefined,
          storageProfile: 'local',
          snapshots: {} as SnapshotReader,
          models: createModelRouter({ requestTimeoutMs: 1_000 }),
          now,
        }),
        ...createAgentReadinessFunctions({
          capturePath: 'worker',
          inngest,
          database,
          readiness: await readinessConfig(),
          telemetry,
          now,
        }),
        // The refresh pages workspaces with a published version; none here,
        // so it reads no document and asks no model.
        ...createBrandVaultFunctions({
          inngest,
          capturePath: 'worker',
          database,
          store: {} as BlobStore,
          providers: {},
          alternativesProcessor: 'pro',
          wikidata: { companyItems: () => Promise.resolve(null) },
          addresses: { addressesOf: () => Promise.resolve([]) },
          modelsFor: () => ({}) as BrandVaultModels,
          telemetry,
          now,
        }),
        // The lease sweep finds no attempt here, so it ends nothing, and its
        // wake is sent nowhere; discovery is no scheduled job.
        ...createSdkSetupFunctions({
          inngest,
          database,
          github: {} as GithubSdkSetup,
          snapshots: undefined,
          setup: { enabled: true, organizationIds: null },
          caps: SDK_SETUP_CAPS,
          events: {
            workAvailable: () => Promise.resolve(),
            attemptReported: () => Promise.resolve(),
          },
          pool: undefined,
          store: undefined,
          telemetry,
          now,
        }),
        ...createNotificationFunctions({ inngest }),
        ...createAgentJourneyFunctions({
          inngest,
          // The monthly job starts the top 100's journeys; none here.
          journeys: {
            run: {},
            start: { startMonthly: () => Promise.resolve(0) },
          } as unknown as AgentJourneyServices,
          timeLimitMs: 60_000,
          telemetry,
        }),
      ];

      const scheduled = registry.flatMap((fn) => {
        const { opts } = fn as unknown as Registered;
        const cron = opts.triggers?.find((trigger) => trigger.cron)?.cron;
        return cron ? [{ fn, id: opts.id, cron }] : [];
      });
      const monitors: string[] = [];
      for (const { fn, id, cron } of scheduled) {
        starts.length = 0;
        checkIns.length = 0;
        const run = await new InngestTestEngine({ function: fn }).execute({
          events: [
            {
              name: 'inngest/scheduled.timer',
              data: { cron },
              ts: NOW.getTime(),
            },
          ],
        });
        expect({ id, error: run.error }).toEqual({ id, error: undefined });
        // One run: started once when it began, ended once with the check-in
        // its start returned, on the job's own monitor and crontab.
        expect({
          id,
          started: starts.map((job) => job.crontab),
          ended: checkIns.map(({ job, checkInId }) => [job.crontab, checkInId]),
        }).toEqual({
          id,
          started: [cron],
          ended: [[cron, 'check-in-1']],
        });
        monitors.push(...checkIns.map(({ job }) => job.monitor));
      }
      expect(scheduled.length).toBeGreaterThan(0);
      expect(new Set(monitors).size).toBe(monitors.length);
    });
  }, 120_000);
});
