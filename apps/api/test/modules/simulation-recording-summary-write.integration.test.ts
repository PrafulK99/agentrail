import {
  BlobNotFoundError,
  storageProfileId,
  type BlobStore,
} from '@agentrail/blob-storage';
import { NonRetriableError } from 'inngest';
import type { DatabaseRuntime } from '@agentrail/db';
import { expect, it, vi } from 'vitest';

import {
  closeExecution,
  findExecutionForReading,
  listPendingRecordingSummaries,
  writeRecordingSummary,
} from '../../src/modules/simulations/execution-repository.js';
import { sweptParts } from '../../src/modules/simulations/record-parts.js';
import { createSimulationRunReadService } from '../../src/modules/simulations/run-read-service.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  storedRecordParts,
} from '../support/simulation-builders.js';

const at = new Date('2026-11-17T09:00:00Z');
const notApplicable = { status: 'not_applicable' } as const;

async function fixture(db: DatabaseRuntime['db']) {
  const graph = await insertActiveOrganizationGraph(db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
  };
  const { run } = await insertQueuedRun(db, scope);
  const runScope = { ...scope, runId: run.id };
  return {
    scope,
    async attempt(number = 1, ended = true) {
      const prefix = `records/${run.id}/attempt-${String(number)}/`;
      const execution = await db
        .insertInto('simulation_executions')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          run_id: run.id,
          attempt: number,
          runner_id: 'northwind/runner',
          lease_expires_at: at,
          started_at: at,
          ended_at: ended ? at : null,
          ending: ended ? 'finished' : null,
          ending_cause: ended ? 'ended' : null,
          closed_by: ended ? 'runner' : null,
          record_parts: ended ? storedRecordParts : null,
          record_prefix: ended ? prefix : null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const target = { ...runScope, executionId: execution.id };
      return {
        target,
        read: async () =>
          (await findExecutionForReading(db, target))?.recording_summary,
        async artifact(kind: 'browser' | 'stream') {
          await db
            .insertInto('simulation_artifacts')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              run_id: run.id,
              execution_id: execution.id,
              kind,
              storage_key:
                prefix +
                (kind === 'browser' ? 'browser/video.mp4' : 'stream.jsonl'),
              byte_count: '100',
              sha256: 'a'.repeat(64),
            })
            .execute();
        },
      };
    },
    service: createSimulationRunReadService({
      database: db,
      store: undefined,
      storageProfile: 'local',
    }),
  };
}

// Fails if someone removes the null guard and overwrites a completed summary.
it('keeps the first recording summary on a repeated write', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const attempt = await (await fixture(db)).attempt();
    expect(
      await writeRecordingSummary(db, {
        ...attempt.target,
        summary: notApplicable,
      }),
    ).toBe(true);
    expect(
      await writeRecordingSummary(db, {
        ...attempt.target,
        summary: {
          status: 'ready',
          pageCount: 1,
          endedOn: 'northwind.example.com',
          segments: [
            {
              label: 'northwind.example.com',
              kind: 'browser',
              durationSeconds: 1,
              share: 1,
              failed: false,
            },
          ],
        },
      }),
    ).toBe(false);
    expect(await attempt.read()).toEqual(notApplicable);
  });
});

// Fails if someone drops the workspace predicate from the update.
it('refuses a write from another workspace in the same organization', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const northwind = await fixture(db);
    const attempt = await northwind.attempt();
    const other = await workspaceBuilder(northwind.scope).insert(db);
    expect(
      await writeRecordingSummary(db, {
        ...attempt.target,
        workspaceId: other.id,
        summary: notApplicable,
      }),
    ).toBe(false);
    expect(await attempt.read()).toBeNull();
  });
});

// Fails if someone tries to open the stream even when there is no video.
it('stores not applicable for a sealed attempt without video', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const northwind = await fixture(db);
    const attempt = await northwind.attempt();
    await attempt.artifact('stream');
    expect(await northwind.service.summarizeRecording(attempt.target)).toBe(
      true,
    );
    expect(await attempt.read()).toEqual(notApplicable);
  });
});

// Fails if someone tries to build a Journey for a video without a stream artifact.
it('stores not applicable for video without a recorded stream', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const northwind = await fixture(db);
    const attempt = await northwind.attempt();
    await attempt.artifact('browser');
    expect(await northwind.service.summarizeRecording(attempt.target)).toBe(
      true,
    );
    expect(await attempt.read()).toEqual(notApplicable);
  });
});

// Fails if someone stops writing not applicable when the lease sweep closes an attempt.
it('stores not applicable when closing an attempt by lease sweep', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const attempt = await (await fixture(db)).attempt(1, false);
    expect(
      await closeExecution(db, {
        ...attempt.target,
        ending: 'interrupted',
        cause: 'lease expired',
        endedAt: at,
        repositoryCommit: null,
        agentReportedVersion: null,
        recordPrefix: null,
        recordParts: sweptParts(
          {
            browserSetup: null,
            productStart: null,
            keyPlacement: null,
            startedSignedIn: false,
            content: null,
            simulatedUserFiles: 0,
          },
          'The Northwind runner stopped checking in.',
        ),
        cpus: null,
        memoryBytes: null,
        closedBy: 'lease_sweep',
        now: at,
      }),
    ).toBe(1);
    expect(await attempt.read()).toEqual(notApplicable);
  });
});

// Fails if someone makes the keyset cursor inclusive and repeats its boundary.
it('advances two backfill pages without repeating an attempt', async () => {
  await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
    const northwind = await fixture(db);
    const first = await northwind.attempt(1);
    const second = await northwind.attempt(2);
    const third = await northwind.attempt(3);
    const scope = { ...northwind.scope, limit: 2 };
    const page = await listPendingRecordingSummaries(db, scope);
    expect(page.map(({ executionId }) => executionId)).toEqual([
      first.target.executionId,
      second.target.executionId,
    ]);
    const next = await listPendingRecordingSummaries(db, {
      ...scope,
      after: page.at(-1),
    });
    expect(next.map(({ executionId }) => executionId)).toEqual([
      third.target.executionId,
    ]);
  });
});

// Fails if missing blobs are retried or ordinary read failures become permanent.
it.each([
  {
    label: 'a missing blob',
    failure: new BlobNotFoundError(),
    permanent: true,
  },
  {
    label: 'a temporary read failure',
    failure: new TypeError('Connection reset'),
    permanent: false,
  },
])(
  'classifies $label and keeps the summary unset',
  async ({ failure, permanent }) => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const attempt = await northwind.attempt();
      await attempt.artifact('browser');
      await attempt.artifact('stream');
      const store: BlobStore = {
        profileId: storageProfileId('local'),
        read: vi.fn().mockRejectedValue(failure),
        create: vi.fn(),
        inspect: vi.fn(),
        list: vi.fn(),
      };
      const service = createSimulationRunReadService({
        database: db,
        store,
        storageProfile: 'local',
      });
      const result = service.summarizeRecording(attempt.target);
      if (permanent) {
        await expect(result).rejects.toBeInstanceOf(NonRetriableError);
      } else {
        await expect(result).rejects.toBe(failure);
      }
      expect(await attempt.read()).toBeNull();
    });
  },
);
