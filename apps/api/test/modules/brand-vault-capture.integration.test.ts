import { randomUUID } from 'node:crypto';
import type { AgentReadinessCaptureReport } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  endSilentCaptureRequest,
  insertCaptureRequest,
} from '../../src/modules/brand-vaults/capture-repository.js';
import { findNewestReadHashes } from '../../src/modules/brand-vaults/repository.js';
import type { CaptureReportedPublisher } from '../../src/modules/brand-vaults/version-events.js';
import { createReadinessExecutionService } from '../../src/modules/agent-readiness/execution-service.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * The Brand Vault's capture queue on the readiness worker's claim and report,
 * and the research function's silence rule, against a real migrated database:
 * the claim's order, its row locks and the scope predicates are PostgreSQL's
 * to decide.
 */

const NOW = new Date('2026-11-03T12:00:00.000Z');
const hours = (count: number) => count * 3_600_000;
const SHA = 'a'.repeat(64);

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

const publishing = (): CaptureReportedPublisher & { sent: unknown[] } => {
  const sent: unknown[] = [];
  return {
    sent,
    publish: (event) => {
      sent.push(event);
      return Promise.resolve();
    },
  };
};

function execution(
  runtime: DatabaseRuntime,
  options: { now?: Date; capturePublisher?: CaptureReportedPublisher } = {},
) {
  return createReadinessExecutionService({
    capturePath: 'worker',
    database: runtime.db,
    publisher: { publish: () => Promise.resolve() },
    endedPublisher: { publish: () => Promise.resolve() },
    capturePublisher: options.capturePublisher ?? publishing(),
    now: () => options.now ?? NOW,
  });
}

async function insertRequest(
  runtime: DatabaseRuntime,
  graph: Graph,
  createdAt: Date = NOW,
) {
  const run = await runtime.db
    .insertInto('brand_research_runs')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      trigger: 'first_fill',
      started_at: createdAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return insertCaptureRequest(runtime.db, {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    researchRunId: run.id,
    urls: [{ url: 'https://mailer.test/', kind: 'website' }],
    now: createdAt,
  });
}

const requestOf = (runtime: DatabaseRuntime, id: string) =>
  runtime.db
    .selectFrom('brand_capture_requests')
    .select(['state', 'results', 'failure_cause'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

const capturesOf = (runtime: DatabaseRuntime) =>
  runtime.db.selectFrom('brand_captures').select(['url', 'sha256']).execute();

function report(
  captureRequestId: string,
  url = 'https://mailer.test/',
): AgentReadinessCaptureReport {
  return {
    workerId: 'worker-a',
    captureRequestId,
    results: [
      { url, finalUrl: 'https://mailer.test/', status: 'read', sha256: SHA },
    ],
  };
}

describe('the claim', () => {
  it('hands out waiting scans before an older capture request', async () => {
    // Fails if someone claims capture requests before (or instead of)
    // waiting scans: a customer's "Scan now" goes first.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertRequest(runtime, graph, new Date(NOW.getTime() - hours(1)));
      const scan = await runtime.db
        .insertInto('agent_readiness_scans')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          state: 'waiting',
          trigger: 'scheduled',
          created_at: NOW,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const claimed = await execution(runtime).claim({
        workerId: 'worker-a',
        capacity: 1,
        claimKey: randomUUID(),
      });

      expect(claimed).toMatchObject([{ kind: 'scan', scanId: scan.id }]);
    });
  });

  it('hands a request another worker is claiming to nobody else', async () => {
    // Fails if someone drops `for update skip locked`: the second worker
    // would wait on the first one's claim, or take the same request.
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const request = await insertRequest(runtime, graph);
        const service = execution(runtime);

        // The first worker's claim, holding the row it took.
        const second = await runtime.db.transaction().execute(async (tx) => {
          await tx
            .selectFrom('brand_capture_requests')
            .select('id')
            .where('id', '=', request.id)
            .forUpdate()
            .execute();
          return Promise.race([
            service.claim({
              workerId: 'worker-b',
              capacity: 1,
              claimKey: randomUUID(),
            }),
            new Promise<'waited'>((resolve) =>
              setTimeout(() => resolve('waited'), 2_000),
            ),
          ]);
        });

        expect(second).toEqual([]);
        expect((await requestOf(runtime, request.id)).state).toBe('waiting');
      },
      { maxConnections: 2 },
    );
  });

  it('never hands out an ended request', async () => {
    // Fails if someone claims by anything but `state = 'waiting'`.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(runtime, graph);
      await runtime.db
        .updateTable('brand_capture_requests')
        .set({
          state: 'ended',
          failure_cause: 'The research run failed.',
          ended_at: NOW,
        })
        .where('id', '=', request.id)
        .execute();

      expect(
        await execution(runtime).claim({
          workerId: 'worker-a',
          capacity: 2,
          claimKey: randomUUID(),
        }),
      ).toEqual([]);
    });
  });

  it("never hands out a deleted workspace's request", async () => {
    // Fails if someone drops the undeleted-workspace predicate.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(runtime, graph);
      await runtime.db
        .updateTable('workspaces')
        .set({ deleted_at: NOW, deleted_by: graph.user.id })
        .where('id', '=', graph.workspace.id)
        .execute();

      expect(
        await execution(runtime).claim({
          workerId: 'worker-a',
          capacity: 2,
          claimKey: randomUUID(),
        }),
      ).toEqual([]);
      expect((await requestOf(runtime, request.id)).state).toBe('waiting');
    });
  });
});

describe('the capture report and the wait', () => {
  it('records a report once, answers its repeat replayed, and announces it once', async () => {
    // Fails if someone answers `lost` to the worker's repeated report (its
    // first answer was lost on the way back), or records it twice.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(runtime, graph);
      const capturePublisher = publishing();
      const service = execution(runtime, { capturePublisher });
      await service.claim({
        workerId: 'worker-a',
        capacity: 1,
        claimKey: randomUUID(),
      });

      expect(await service.reportCapture(report(request.id))).toEqual({
        kind: 'recorded',
      });
      expect(await service.reportCapture(report(request.id))).toEqual({
        kind: 'replayed',
      });

      expect(await requestOf(runtime, request.id)).toMatchObject({
        state: 'ended',
        failure_cause: null,
        results: report(request.id).results,
      });
      expect(await capturesOf(runtime)).toEqual([
        { url: 'https://mailer.test/', sha256: SHA },
      ]);
      expect(capturePublisher.sent).toEqual([
        {
          name: 'brand-vault/capture.reported',
          data: {
            schemaVersion: 1,
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            captureRequestId: request.id,
          },
        },
      ]);
    });
  });

  it('keeps the cause of a capture that ended for our reason', async () => {
    // Fails if someone drops the worker's failure: a collector that never
    // started reported an empty list, and research read parcelbox-com.test's
    // competitors' homepages as unreadable (2026-11-09).
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(runtime, graph);
      const service = execution(runtime);
      await service.claim({
        workerId: 'worker-a',
        capacity: 1,
        claimKey: randomUUID(),
      });

      expect(
        await service.reportCapture({
          workerId: 'worker-a',
          captureRequestId: request.id,
          results: [],
          failure: {
            ending: 'failed',
            cause:
              'The scan could not start because of a problem on our side. Try scanning again.',
          },
        }),
      ).toEqual({ kind: 'recorded' });

      expect(await requestOf(runtime, request.id)).toEqual({
        state: 'ended',
        results: null,
        failure_cause:
          'The scan could not start because of a problem on our side. Try scanning again.',
      });
    });
  });

  it('refuses a report on a request already ended for silence', async () => {
    // Fails if someone accepts a report on a request the research function
    // ended for silence: its failure cause would be overwritten, or both set.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(runtime, graph);
      const claimedAt = new Date(NOW.getTime() - hours(1));
      await execution(runtime, { now: claimedAt }).claim({
        workerId: 'worker-a',
        capacity: 1,
        claimKey: randomUUID(),
      });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        requestId: request.id,
      };
      expect(
        await endSilentCaptureRequest(runtime.db, { ...scope, now: NOW }),
      ).toBe(true);
      const capturePublisher = publishing();

      expect(
        await execution(runtime, { capturePublisher }).reportCapture(
          report(request.id),
        ),
      ).toEqual({ kind: 'lost' });

      expect(await requestOf(runtime, request.id)).toMatchObject({
        state: 'ended',
        results: null,
      });
      expect(await capturesOf(runtime)).toEqual([]);
      expect(capturePublisher.sent).toEqual([]);
    });
  });

  it('ends the request and writes its captures in one transaction', async () => {
    // Fails if someone writes the `brand_captures` rows outside the
    // transaction that ends the request: a capture row the database refuses
    // would leave the request ended with results that were never recorded.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(runtime, graph);
      const service = execution(runtime);
      await service.claim({
        workerId: 'worker-a',
        capacity: 1,
        claimKey: randomUUID(),
      });

      // brand_captures_url_check refuses anything but http(s) and cli+.
      await expect(
        service.reportCapture(report(request.id, 'ftp://mailer.test/')),
      ).rejects.toThrow(/brand_captures_url_check/);

      expect(await requestOf(runtime, request.id)).toMatchObject({
        state: 'running',
        results: null,
      });
      expect(await capturesOf(runtime)).toEqual([]);
    });
  });

  it('leaves a request still waiting behind scans, however old', async () => {
    // Fails if someone ends a request that is still waiting for silence:
    // silence counts from the claim, not from when the request was made.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const request = await insertRequest(
        runtime,
        graph,
        new Date(NOW.getTime() - hours(24)),
      );

      expect(
        await endSilentCaptureRequest(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          requestId: request.id,
          now: NOW,
        }),
      ).toBe(false);
      expect((await requestOf(runtime, request.id)).state).toBe('waiting');
    });
  });
});

describe('the hashes a change run compares against', () => {
  it("never takes a failed run's reads", async () => {
    // Fails if someone takes the newest read whatever its run's ending: a
    // failed run wrote no facts, so a change run compared against its reads
    // would find nothing moved and skip what that run never stored
    // (context.dev's first fill failed at publish, local chain, 2026-11-08).
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const readBy = async (
        startedAt: Date,
        sha256: string,
        failureCause: string | null,
      ) => {
        const run = await runtime.db
          .insertInto('brand_research_runs')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            trigger: 'first_fill',
            started_at: startedAt,
            ended_at: new Date(startedAt.getTime() + hours(1)),
            sources: JSON.stringify([]),
            failure_cause: failureCause,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await runtime.db
          .insertInto('brand_capture_requests')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            research_run_id: run.id,
            state: 'ended',
            urls: JSON.stringify([
              { url: 'https://mailer.test/', kind: 'website' },
            ]),
            results: JSON.stringify([
              { url: 'https://mailer.test/', status: 'read', sha256 },
            ]),
            claimed_at: startedAt,
            ended_at: startedAt,
            created_at: startedAt,
          })
          .execute();
      };
      await readBy(new Date(NOW.getTime() - hours(48)), SHA, null);
      await readBy(
        new Date(NOW.getTime() - hours(2)),
        'b'.repeat(64),
        'Research stopped because of a problem on our side.',
      );

      const hashes = await findNewestReadHashes(runtime.db, {
        ...scope,
        urls: ['https://mailer.test/'],
      });

      expect([...hashes]).toEqual([['https://mailer.test/', SHA]]);
    });
  });
});
