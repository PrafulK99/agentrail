import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { findJudgedRunForMovingUp } from '../../src/modules/workflows/moving-up-repository.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertEndedRun,
  insertPair,
  insertMailer,
  judged,
  point,
} from '../support/judged-runs.js';

// Mailer's workspace (labelled): `wf_send_email` v1 in use, its runs judged
// pass by pass through judging's own writer.
const done = {
  coverage: [judged('outcome')],
  dataPoints: [point('outcome', { outcome: 'used_the_product' as const })],
  failures: [],
};
const undetermined = {
  coverage: [judged('outcome')],
  dataPoints: [point('outcome', { outcome: 'undetermined' as const })],
  failures: [],
};

async function latestPass(db: DatabaseExecutor, runId: string) {
  const pass = await db
    .selectFrom('simulation_judging_passes')
    .select('id')
    .where('run_id', '=', runId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirstOrThrow();
  return pass.id;
}

describe("moving up's read", () => {
  // Fails if someone lets a gate run's done count as the version's first, or
  // counts only current outcome rows or every pass of the run: a second done
  // run, or the first done run judged again, would start the writer again.
  it('finds the first done run of a version, and only its first judgment', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const mailer = await insertMailer(db);
      const pair = await insertPair(db, 'codex');
      const read = async (runId: string) =>
        findJudgedRunForMovingUp(db, {
          ...mailer.scope,
          runId,
          passId: await latestPass(db, runId),
        });

      await insertEndedRun(runtime, mailer, {
        pair,
        at: new Date('2026-11-21T08:00:00Z'),
        kind: 'gate',
        judging: [done],
      });
      const first = await insertEndedRun(runtime, mailer, {
        pair,
        at: new Date('2026-11-21T09:00:00Z'),
        judging: [done],
      });
      const second = await insertEndedRun(runtime, mailer, {
        pair,
        at: new Date('2026-11-21T10:00:00Z'),
        judging: [done],
      });

      expect(await read(first)).toMatchObject({
        runKind: 'scenario',
        versionId: mailer.workflowVersionId,
        versionInUseId: mailer.workflowVersionId,
        outcome: 'used_the_product',
        judgedBefore: false,
        doneBefore: false,
      });
      expect(await read(second)).toMatchObject({ doneBefore: true });

      // The first done run judged again (a backfill): not its first judgment.
      const rejudged = await insertEndedRun(runtime, mailer, {
        pair,
        at: new Date('2026-11-21T11:00:00Z'),
        judging: [done, done],
      });
      expect(await read(rejudged)).toMatchObject({ judgedBefore: true });
    });
  });

  // Fails if someone counts a done reached by judging a run again: after a
  // prompt change and a backfill, a run first judged undetermined and now
  // done would take the version's one try, and no later run could move it up.
  it('leaves the try to the next run when an earlier run turned done only when judged again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const mailer = await insertMailer(db);
      const pair = await insertPair(db, 'codex');
      await insertEndedRun(runtime, mailer, {
        pair,
        at: new Date('2026-11-21T09:00:00Z'),
        judging: [undetermined, done],
      });
      const next = await insertEndedRun(runtime, mailer, {
        pair,
        at: new Date('2026-11-21T10:00:00Z'),
        judging: [done],
      });
      expect(
        await findJudgedRunForMovingUp(db, {
          ...mailer.scope,
          runId: next,
          passId: await latestPass(db, next),
        }),
      ).toMatchObject({ judgedBefore: false, doneBefore: false });
    });
  });
});
