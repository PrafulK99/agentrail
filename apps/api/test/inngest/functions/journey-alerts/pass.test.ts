import { InngestTestEngine } from '@inngest/test';
import { expect, it, vi } from 'vitest';
import {
  createJourneyAlertsDueDispatcherFunction,
  createJourneyAlertsPassFunction,
} from '../../../../src/inngest/functions/journey-alerts/pass.js';
import {
  duePassEventOf,
  type JourneyAlertsPassService,
} from '../../../../src/modules/journey-alerts/index.js';
import { alertsClient } from '../../../support/alerts-inngest.js';

const scope = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const due = new Date(123_456);

// Fails if distinct deadlines within the same minute share an Inngest event
// id (causing 24h deduplication to drop the second wake) or identical deadlines
// fail to deduplicate.
it('keys the due event id by workspace and exact deadline so same-minute wakes do not collide', () => {
  expect(duePassEventOf(scope, due)).toEqual({
    id: `journey-alerts-due-${scope.workspaceId}-123456`,
    ts: 123_456,
    name: 'journey-alerts/pass.due',
    data: { schemaVersion: 1, ...scope },
  });
  expect(duePassEventOf(scope, new Date(123_456)).id).toBe(
    duePassEventOf(scope, due).id,
  );
  // Two staggered settlements within the same minute (e.g. 12:06:01 and 12:06:45).
  expect(duePassEventOf(scope, new Date('2026-11-10T12:06:45Z')).id).not.toBe(
    duePassEventOf(scope, new Date('2026-11-10T12:06:01Z')).id,
  );
});

const passStartedAt = new Date(60_000);

async function runPass(later: number, deadline: Date | null = due) {
  const { client, sent } = alertsClient();
  const nextDueAt = vi.fn(() => Promise.resolve(deadline));
  const pass: JourneyAlertsPassService = {
    nextDueAt,
    workspacesToEvaluate: () => Promise.resolve([]),
    start: () =>
      Promise.resolve({ startedAt: passStartedAt, firstPass: false }),
    stopsToAlert: () => Promise.resolve([]),
    evaluate: (_, { after }) =>
      Promise.resolve({
        after:
          after === null ? { lastReceivedAt: new Date(0), id: 'first' } : null,
        later: after === null ? later : 0,
        evaluated: 1,
        replaced: 0,
        newStopIds: [],
      }),
  };
  const fn = createJourneyAlertsPassFunction(client, pass);
  const { error, result } = await new InngestTestEngine({
    function: fn,
  }).execute({
    events: [
      {
        name: 'journey-alerts/pass.requested',
        data: { schemaVersion: 1, ...scope },
      },
    ],
  });
  expect(error).toBeUndefined();
  expect(result).toMatchObject({ evaluated: 2 });
  return { nextDueAt, sent, fn };
}

// Fails if a deferred journey's future deadline is dropped or omits `after`.
it('schedules the attempt deadline when an earlier page deferred a journey', async () => {
  const future = new Date(passStartedAt.getTime() + 120_000);
  const { nextDueAt, sent } = await runPass(1, future);
  expect(nextDueAt).toHaveBeenCalledWith(scope, { after: passStartedAt });
  expect(sent).toMatchObject([duePassEventOf(scope, future)]);
});

// Fails if staggered settlements are dropped when the current pass had zero deferrals.
it('schedules the next future settlement after a clean pass with zero deferrals', async () => {
  const nextSettlement = new Date(passStartedAt.getTime() + 180_000);
  const { nextDueAt, sent } = await runPass(0, nextSettlement);
  expect(nextDueAt).toHaveBeenCalledWith(scope, { after: passStartedAt });
  expect(sent).toMatchObject([duePassEventOf(scope, nextSettlement)]);
});

// Fails if a pass schedules a wake when no future deadline remains.
it('schedules nothing when no future deadline remains', async () => {
  const { nextDueAt, sent } = await runPass(0, null);
  expect(nextDueAt).toHaveBeenCalledWith(scope, { after: passStartedAt });
  expect(sent).toEqual([]);
});

// Fails if a stalled projection schedules a pass immediately after every deferral.
it('leaves overdue attempts to the sweep', async () => {
  const { sent } = await runPass(1, passStartedAt);
  expect(sent).toEqual([]);
});

// Fails if a future timer holds the pass lock or passes can overlap.
it('reserves the workspace singleton only for immediate passes', async () => {
  const dispatcher = createJourneyAlertsDueDispatcherFunction(
    alertsClient().client,
  );
  expect(dispatcher.opts.singleton).toBeUndefined();
  expect((await runPass(0, null)).fn.opts.singleton).toEqual({
    key: 'event.data.workspaceId',
    mode: 'skip',
  });
});

// Fails if a due timer schedules another timer or forwards its future timestamp.
it('dispatches a due timer as an immediate workspace pass', async () => {
  const { client, sent } = alertsClient();
  const dispatcher = createJourneyAlertsDueDispatcherFunction(client);
  expect(dispatcher.opts.triggers).toEqual([
    { event: 'journey-alerts/pass.due' },
  ]);
  const timer = duePassEventOf(scope, new Date(Date.now() + 120_000));
  const { error } = await new InngestTestEngine({
    function: dispatcher,
  }).execute({ events: [timer] });
  expect(error).toBeUndefined();
  expect(sent).toMatchObject([
    {
      name: 'journey-alerts/pass.requested',
      data: timer.data,
    },
  ]);
  expect(sent[0]).toHaveProperty('ts', expect.any(Number));
  expect(sent[0]).not.toMatchObject({ ts: timer.ts });
});
