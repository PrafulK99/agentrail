import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it, vi } from 'vitest';

import { createSimulationJudgingBackfillFunction } from '../../../../src/inngest/functions/simulation-judging/backfill.js';
import type { JudgingHistoryService } from '../../../../src/modules/simulation-judging/history-service.js';

import type { SimulationJudgingService } from '../../../../src/modules/simulation-judging/judging-service.js';

const scope = {
  schemaVersion: 1,
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const cursor = '019a0000-0000-7000-8000-0000000000c1';

// Fails if a historical update drops the cursor on the next batch,
// or dispatches rejudging instead of updating stored facts.
it.each(['conclusions', 'billing_cleanup'] as const)(
  'runs %s in ordered database batches without requesting judging',
  async (reason) => {
    const update = vi
      .fn<JudgingHistoryService['backfillHistoricalBatch']>()
      .mockResolvedValueOnce({ updated: 2, next: cursor })
      .mockResolvedValueOnce({ updated: 1, next: null });
    const rejudge = vi.fn<JudgingHistoryService['runsToJudgeAgain']>();
    const engine = new InngestTestEngine({
      function: createSimulationJudgingBackfillFunction(
        new Inngest({
          id: 'judging-backfill-test',
          logger: pino({ enabled: false }),
        }),
        {
          backfillHistoricalBatch: update,
          runsToJudgeAgain: rejudge,
          runsOnOtherVault: () => Promise.resolve([]),
          unjudgedRuns: () => Promise.resolve([]),
          failedOnOurSide: () => Promise.resolve([]),
          workspacesNeedingConclusionBackfill: () => Promise.resolve([]),
          workspacesNeedingBillingCleanup: () => Promise.resolve([]),
          outdatedVersionRuns: () => Promise.resolve([]),
        },
        2,
      ),
    });
    const data = { ...scope, reason };
    const { result, error, ctx } = await engine.execute({
      events: [{ name: 'simulation/judging.backfill-requested', data }],
    });
    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'updated', runs: 3 });
    expect(update.mock.calls).toEqual([
      [data, { after: null, limit: 2 }],
      [data, { after: cursor, limit: 2 }],
    ]);
    expect(rejudge).not.toHaveBeenCalled();
    expect(ctx.step.sendEvent).not.toHaveBeenCalled();
  },
);

// Fails if someone requests a full page when only one pass is left in the cap.
it('stops phase classification at the requested pass cap across pages', async () => {
  const first = {
    passId: 'first',
    runId: 'run-first',
    executionId: 'exec-first',
  };
  const second = {
    passId: 'second',
    runId: 'run-second',
    executionId: 'exec-second',
  };
  const third = {
    passId: 'third',
    runId: 'run-third',
    executionId: 'exec-third',
  };
  const unexpected = {
    passId: 'extra',
    runId: 'run-extra',
    executionId: 'exec-extra',
  };
  const list = vi.fn(
    (_scope: unknown, page: { after: string | null; limit: number }) =>
      Promise.resolve(
        (page.after === null ? [first, second] : [third, unexpected]).slice(
          0,
          page.limit,
        ),
      ),
  );
  const classify = vi
    .fn<NonNullable<SimulationJudgingService['phaseBackfill']>['classify']>()
    .mockResolvedValue({ kind: 'failed', cause: 'Stub model failure' });
  const save = vi.fn().mockResolvedValue(undefined);
  const engine = new InngestTestEngine({
    function: createSimulationJudgingBackfillFunction(
      new Inngest({
        id: 'phase-backfill-test',
        logger: pino({ enabled: false }),
      }),
      {
        backfillHistoricalBatch: vi.fn(),
        runsToJudgeAgain: vi.fn(),
        runsOnOtherVault: vi.fn(),
        unjudgedRuns: vi.fn(),
        failedOnOurSide: vi.fn(),
        workspacesNeedingConclusionBackfill: vi.fn(),
        workspacesNeedingBillingCleanup: vi.fn(),
        outdatedVersionRuns: vi.fn(),
      },
      2,
      { list, classify, save },
    ),
  });
  const data = { ...scope, reason: 'phases', maxPasses: 3 };
  const { result, error } = await engine.execute({
    events: [{ name: 'simulation/judging.backfill-requested', data }],
  });
  expect(error).toBeUndefined();
  expect(result).toEqual({ kind: 'phases', passes: 3 });
  expect(list.mock.calls.map(([, page]) => page)).toEqual([
    { after: null, limit: 2 },
    { after: second.passId, limit: 1 },
  ]);
  expect(classify.mock.calls.map(([, pass]) => pass)).toEqual([
    first,
    second,
    third,
  ]);
});
