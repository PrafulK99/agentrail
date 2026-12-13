import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';

import {
  AuthEventCheckpointBaselineMismatchError,
  establishAuthEventCheckpointBaseline,
} from '../src/index.js';
import { withDatabaseTestFixture } from './support/database.js';

function runBaselineCli(connectionString: string, baselineAt: string) {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: connectionString,
  };
  delete childEnv.FORCE_COLOR;
  delete childEnv.NO_COLOR;
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx/esm',
          'src/cli/auth-event-checkpoint-baseline.ts',
          '--baseline-at',
          baselineAt,
        ],
        {
          cwd: new URL('..', import.meta.url).pathname,
          env: childEnv,
        },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (value: Buffer) => (stdout += value.toString()));
      child.stderr.on('data', (value: Buffer) => (stderr += value.toString()));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    },
  );
}

describe('auth event checkpoint baseline deployment command core', () => {
  it('inserts once, permits progressed replay, and refuses a different baseline', async () => {
    await withDatabaseTestFixture(async ({ runtime }) => {
      const baseline = new Date('2026-08-16T00:00:00.000Z');
      await expect(
        establishAuthEventCheckpointBaseline(runtime.db, baseline),
      ).resolves.toMatchObject({
        streamName: 'auth_events',
        baselineAt: baseline,
      });
      await runtime.db
        .updateTable('auth_sync_checkpoints')
        .set({
          closed_through_at: new Date('2026-08-16T01:00:00.000Z'),
          version: 4,
        })
        .where('stream_name', '=', 'auth_events')
        .execute();
      await expect(
        establishAuthEventCheckpointBaseline(runtime.db, baseline),
      ).resolves.toMatchObject({
        closedThroughAt: new Date('2026-08-16T01:00:00.000Z'),
        version: '4',
      });
      const beforeMismatch = await runtime.db
        .selectFrom('auth_sync_checkpoints')
        .selectAll()
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();
      await expect(
        establishAuthEventCheckpointBaseline(
          runtime.db,
          new Date('2026-08-15T00:00:00.000Z'),
        ),
      ).rejects.toBeInstanceOf(AuthEventCheckpointBaselineMismatchError);
      const afterMismatch = await runtime.db
        .selectFrom('auth_sync_checkpoints')
        .selectAll()
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();
      expect(afterMismatch).toEqual(beforeMismatch);
    });
  }, 120_000);

  it('rejects invalid, non-UTC, and future CLI instants without writing a checkpoint', async () => {
    await withDatabaseTestFixture(async ({ runtime, connectionString }) => {
      for (const [baselineAt, reason] of [
        [
          '2026-02-30T00:00:00.000Z',
          'baseline must be a past RFC3339 UTC instant',
        ],
        [
          '2026-08-16T00:00:00.000+00:00',
          'baseline must be an RFC3339 UTC instant',
        ],
        [
          '2999-01-01T00:00:00.000Z',
          'baseline must be a past RFC3339 UTC instant',
        ],
      ] as const) {
        const result = await runBaselineCli(connectionString, baselineAt);
        expect(result).toEqual({
          code: 1,
          stdout: '',
          stderr: `Auth-event checkpoint baseline failed: ${reason}\n`,
        });
        expect(
          await runtime.db
            .selectFrom('auth_sync_checkpoints')
            .select(({ fn }) => fn.countAll<string>().as('count'))
            .executeTakeFirstOrThrow(),
        ).toEqual({ count: '0' });
      }
    });
  }, 120_000);

  it('runs as a deployment process and emits only safe verification output', async () => {
    await withDatabaseTestFixture(async ({ connectionString }) => {
      const result = await runBaselineCli(
        connectionString,
        '2026-08-16T00:00:00.000Z',
      );
      expect(result).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(result.stdout)).toMatchObject({
        streamName: 'auth_events',
        hasWindow: false,
        hasCursor: false,
        hasLease: false,
      });
    });
  }, 120_000);
});
