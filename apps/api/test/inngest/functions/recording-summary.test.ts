import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { expect, it, vi } from 'vitest';

import { createRecordingSummaryFunctions } from '../../../src/inngest/functions/recording-summary.js';
import {
  RECORDING_SUMMARY_BACKFILL_REQUESTED,
  RECORDING_SUMMARY_REQUESTED,
} from '../../../src/modules/simulations/recording-summary-events.js';

const scope = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const runId = '019a0000-0000-7000-8000-0000000000c1';

// Fails if a full page passes the wrong cursor or a short page schedules another invocation.
it('chains a full recording backfill page and stops after the short page', async () => {
  const first = {
    runId,
    attempt: 1,
    executionId: '019a0000-0000-7000-8000-0000000000d1',
  };
  const second = {
    runId,
    attempt: 2,
    executionId: '019a0000-0000-7000-8000-0000000000d2',
  };
  const third = {
    runId,
    attempt: 3,
    executionId: '019a0000-0000-7000-8000-0000000000d3',
  };
  const listPendingRecordingSummaries = vi.fn(
    ({ after }: { after?: { attempt: number } | undefined }) =>
      Promise.resolve(after?.attempt === 2 ? [third] : [first, second]),
  );
  const [, backfill] = createRecordingSummaryFunctions(
    new Inngest({
      id: 'recording-summary-backfill-test',
      logger: pino({ enabled: false }),
    }),
    { listPendingRecordingSummaries, summarizeRecording: vi.fn() },
    2,
  );
  const engine = () => new InngestTestEngine({ function: backfill });
  const continuation = { ...scope, after: { runId, attempt: 2 } };
  const steps = () => [
    { id: 'queue-attempts', handler: () => ({ ids: ['queued-attempts'] }) },
    { id: 'queue-next-page', handler: () => ({ ids: ['queued-next-page'] }) },
  ];
  const page = await engine().execute({
    steps: steps(),
    events: [
      {
        id: 'first-page',
        name: RECORDING_SUMMARY_BACKFILL_REQUESTED,
        data: scope,
      },
    ],
  });
  expect(page.error).toBeUndefined();
  expect(page.result).toEqual({ queued: 2 });
  expect(page.ctx.step.sendEvent).toHaveBeenNthCalledWith(
    1,
    'queue-attempts',
    [first, second].map(({ executionId }) => ({
      id: `recording-summary-first-page-${executionId}`,
      name: RECORDING_SUMMARY_REQUESTED,
      data: { ...scope, runId, executionId },
    })),
  );
  expect(page.ctx.step.sendEvent).toHaveBeenNthCalledWith(
    2,
    'queue-next-page',
    {
      name: RECORDING_SUMMARY_BACKFILL_REQUESTED,
      data: continuation,
    },
  );

  const last = await engine().execute({
    steps: steps(),
    events: [
      {
        id: 'last-page',
        name: RECORDING_SUMMARY_BACKFILL_REQUESTED,
        data: continuation,
      },
    ],
  });
  expect(last.error).toBeUndefined();
  expect(last.result).toEqual({ queued: 1 });
  expect(last.ctx.step.sendEvent).toHaveBeenCalledExactlyOnceWith(
    'queue-attempts',
    [
      {
        id: `recording-summary-last-page-${third.executionId}`,
        name: RECORDING_SUMMARY_REQUESTED,
        data: { ...scope, runId, executionId: third.executionId },
      },
    ],
  );
  expect(listPendingRecordingSummaries.mock.calls).toEqual([
    [{ ...scope, after: undefined, limit: 2 }],
    [{ ...continuation, limit: 2 }],
  ]);
});
