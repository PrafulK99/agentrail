import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it, vi } from 'vitest';

import {
  JUDGING_AUTO_BACKFILL,
  createSimulationJudgingAutoBackfillFunction,
} from '../../../../src/inngest/functions/simulation-judging/auto-backfill.js';
import type { JudgingHistoryService } from '../../../../src/modules/simulation-judging/history-service.js';
import {
  JUDGING_AUTO_BACKFILL_REQUESTED,
  JUDGING_BACKFILL_REQUESTED,
  RUN_JUDGING_REQUESTED,
} from '../../../../src/modules/simulation-judging/judging-events.js';

const ORG = '019a0000-0000-7000-8000-0000000000a1';
const WS = '019a0000-0000-7000-8000-0000000000b1';
const RUN = '019a0000-0000-7000-8000-0000000000c1';
const PASS = '019a0000-0000-7000-8000-0000000000d1';

// Fails if automatic background backfill stops dispatching conclusions,
// billing cleanups, or outdated-version re-judging waves without CLI input.
it('dispatches conclusion, billing cleanup, and bounded version re-judging events automatically', async () => {
  const history: JudgingHistoryService = {
    backfillHistoricalBatch: vi.fn(),
    runsToJudgeAgain: vi.fn(),
    runsOnOtherVault: vi.fn(),
    unjudgedRuns: vi.fn(),
    failedOnOurSide: vi.fn(),
    workspacesNeedingConclusionBackfill: vi
      .fn()
      .mockResolvedValue([{ orgId: ORG, workspaceId: WS }]),
    workspacesNeedingBillingCleanup: vi
      .fn()
      .mockResolvedValue([{ orgId: ORG, workspaceId: WS }]),
    outdatedVersionRuns: vi.fn().mockResolvedValue([
      {
        orgId: ORG,
        workspaceId: WS,
        runId: RUN,
        latestPassId: PASS,
        kinds: ['final_choice', 'company_host_visited'],
      },
    ]),
  };
  const startCheckIn = vi.fn(() => 'check-in');
  const checkIn = vi.fn();
  const engine = new InngestTestEngine({
    function: createSimulationJudgingAutoBackfillFunction(
      new Inngest({
        id: 'judging-auto-backfill-test',
        logger: pino({ enabled: false }),
      }),
      history,
      { startCheckIn, checkIn },
      { workspacesPerSweep: 10, outdatedRunsPerSweep: 25 },
    ),
  });
  const { result, error, ctx } = await engine.execute({
    events: [{ name: JUDGING_AUTO_BACKFILL_REQUESTED, data: {} }],
    steps: [
      { id: 'send-conclusion-backfills', handler: () => ({ ids: ['1'] }) },
      { id: 'send-billing-cleanups', handler: () => ({ ids: ['2'] }) },
      { id: 'send-outdated-version-runs', handler: () => ({ ids: ['3'] }) },
    ],
  });
  expect(error).toBeUndefined();
  expect(result).toEqual({
    conclusionWorkspaces: 1,
    billingWorkspaces: 1,
    outdatedVersionRuns: 1,
  });
  // A requested run is not the monitored schedule: it opens no check-in.
  expect(startCheckIn).not.toHaveBeenCalled();
  expect(checkIn).not.toHaveBeenCalled();
  expect(ctx.step.sendEvent).toHaveBeenCalledWith(
    'send-conclusion-backfills',
    expect.arrayContaining([
      expect.objectContaining({
        name: JUDGING_BACKFILL_REQUESTED,
        data: {
          schemaVersion: 1,
          orgId: ORG,
          workspaceId: WS,
          reason: 'conclusions',
        },
      }),
    ]),
  );
  expect(ctx.step.sendEvent).toHaveBeenCalledWith(
    'send-billing-cleanups',
    expect.arrayContaining([
      expect.objectContaining({
        name: JUDGING_BACKFILL_REQUESTED,
        data: {
          schemaVersion: 1,
          orgId: ORG,
          workspaceId: WS,
          reason: 'billing_cleanup',
        },
      }),
    ]),
  );
  expect(ctx.step.sendEvent).toHaveBeenCalledWith(
    'send-outdated-version-runs',
    expect.arrayContaining([
      expect.objectContaining({
        name: RUN_JUDGING_REQUESTED,
        data: {
          schemaVersion: 1,
          orgId: ORG,
          workspaceId: WS,
          runId: RUN,
          trigger: 'judged_again',
          kinds: ['final_choice', 'company_host_visited'],
        },
      }),
    ]),
  );
});

// Fails if someone opens the cron monitor's check-in on a requested run too:
// a requested run that fails leaves it open until it times out. Or if the
// cron tick, or a run started by hand from Inngest, stops checking in.
it.each(['inngest/scheduled.timer', 'inngest/function.invoked'])(
  'checks in on %s',
  async (name) => {
    const startCheckIn = vi.fn(() => 'check-in');
    const checkIn = vi.fn();
    const empty = vi.fn().mockResolvedValue([]);
    const engine = new InngestTestEngine({
      function: createSimulationJudgingAutoBackfillFunction(
        new Inngest({
          id: 'judging-auto-backfill-tick-test',
          logger: pino({ enabled: false }),
        }),
        {
          workspacesNeedingConclusionBackfill: empty,
          workspacesNeedingBillingCleanup: empty,
          outdatedVersionRuns: empty,
        } as unknown as JudgingHistoryService,
        { startCheckIn, checkIn },
      ),
    });

    const { error } = await engine.execute({
      events: [{ name, data: { cron: '' } }],
    });

    expect(error).toBeUndefined();
    expect(startCheckIn).toHaveBeenCalledWith(JUDGING_AUTO_BACKFILL);
    expect(checkIn).toHaveBeenCalledWith(JUDGING_AUTO_BACKFILL, 'check-in');
  },
);
