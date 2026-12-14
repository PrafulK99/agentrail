import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createRawRetentionSweepFunction } from '../../../../src/inngest/functions/raw-retention/sweep.js';
import { createRawRetentionWorkspaceFunction } from '../../../../src/inngest/functions/raw-retention/workspace.js';
import type {
  RawRetentionService,
  RetentionOutcome,
  RetentionStep,
  WorkspaceScope,
} from '../../../../src/modules/raw-retention/index.js';

const A: WorkspaceScope = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const B: WorkspaceScope = {
  ...A,
  workspaceId: A.workspaceId.replace('b1', 'b2'),
};
const C: WorkspaceScope = {
  ...A,
  workspaceId: A.workspaceId.replace('b1', 'b3'),
};

function client(sent: string[][] = []) {
  return new Inngest({
    id: 'raw-retention-test',
    eventKey: 'test-event-key',
    logger: pino({ enabled: false }),
    fetch: (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string')
        throw new Error('the client sent a body that is not JSON text');
      const events = JSON.parse(init.body) as { data: WorkspaceScope }[];
      sent.push(events.map((event) => event.data.workspaceId));
      return Promise.resolve(
        Response.json({ ids: events.map((_, i) => String(i)), status: 200 }),
      );
    },
  });
}

function service(
  pages: WorkspaceScope[][],
  outcomes: Partial<Record<RetentionStep, RetentionOutcome[]>> = {},
) {
  const asked: { after: string | null; limit: number }[] = [];
  const retained: { step: RetentionStep; dryRun: boolean; at: Date }[] = [];
  const state: RawRetentionService & {
    asked: typeof asked;
    retained: typeof retained;
  } = {
    asked,
    retained,
    liveWorkspaces: (page) => {
      asked.push(page);
      return Promise.resolve(pages.shift() ?? []);
    },
    retain: (_scope, step, mode) => {
      retained.push({ step, dryRun: mode.dryRun, at: mode.at });
      return Promise.resolve(
        outcomes[step]?.shift() ?? { kind: 'chunk', rows: 0, more: false },
      );
    },
  };
  return state;
}

describe('the retention sweep, through Inngest', () => {
  // Fails if someone stops after the first page: workspaces past it would
  // never be retained.
  it('asks for every page of live workspaces, then checks in', async () => {
    const sent: string[][] = [];
    const checkIns: string[] = [];
    const retention = service([[A, B], [C]]);
    const { result, error } = await new InngestTestEngine({
      function: createRawRetentionSweepFunction(
        client(sent),
        retention,
        {
          startCheckIn: () => 'check-in',
          checkIn: (job) => checkIns.push(job.monitor),
        },
        2,
      ),
    }).execute({ events: [{ name: 'inngest/scheduled.timer', data: {} }] });

    expect(error).toBeUndefined();
    expect(result).toEqual({ workspaces: 3 });
    expect(sent).toEqual([[A.workspaceId, B.workspaceId], [C.workspaceId]]);
    expect(retention.asked).toEqual([
      { after: null, limit: 2 },
      { after: B.workspaceId, limit: 2 },
    ]);
    expect(checkIns).toEqual(['raw-retention-sweep']);
  });
});

describe('the workspace retention job, through Inngest', () => {
  function run(
    retention: RawRetentionService,
    dryRun: boolean,
    now?: () => Date,
  ) {
    return new InngestTestEngine({
      function: createRawRetentionWorkspaceFunction(
        client(),
        retention,
        dryRun,
        now,
      ),
    }).execute({
      events: [
        {
          name: 'raw-retention/workspace.requested',
          data: { schemaVersion: 1, ...A },
        },
      ],
    });
  }

  // Fails if someone stops a table after its first chunk (a table past one
  // chunk would never finish), or lets the keys' skip under a queue backlog
  // end the workspace (the rest of its tables must still be retained).
  it('asks again while a table has more, and moves on from a table that is skipped', async () => {
    const retention = service([], {
      revisions: [
        { kind: 'chunk', rows: 200_000, more: true },
        { kind: 'chunk', rows: 5, more: false },
      ],
      keys: [{ kind: 'skipped', reason: 'queue-backlog' }],
    });
    const { result, error } = await run(retention, false);

    expect(error).toBeUndefined();
    expect(retention.retained.map((call) => call.step)).toEqual([
      'rollup',
      'ledger',
      'keys',
      'revisions',
      'revisions',
      'coverage',
      'runs',
      'journeys',
      'alert-outcomes',
      'daily-counts',
    ]);
    expect(result).toEqual({
      dryRun: false,
      rollup: 0,
      ledger: 0,
      keys: 0,
      revisions: 200_005,
      coverage: 0,
      runs: 0,
      journeys: 0,
      'alert-outcomes': 0,
      'daily-counts': 0,
    });
  });

  // Fails if someone lets the flag fall out of the call: a pass that must
  // only count would delete.
  it('hands the dry-run flag to every step', async () => {
    const retention = service([]);
    const { result } = await run(retention, true);

    expect(retention.retained.every((call) => call.dryRun)).toBe(true);
    expect(result).toMatchObject({ dryRun: true });
  });

  // Fails if someone reads the clock again for each step or chunk: a dry run
  // would then count rows against a cutoff the real pass has moved past.
  it('ages every step of a pass from one instant', async () => {
    const retention = service([], {
      revisions: [
        { kind: 'chunk', rows: 1, more: true },
        { kind: 'chunk', rows: 1, more: false },
      ],
    });
    let reads = 0;
    const { error } = await run(
      retention,
      false,
      () => new Date(Date.UTC(2026, 10, 22, 12, 0, (reads += 1))),
    );

    expect(error).toBeUndefined();
    expect(retention.retained.length).toBeGreaterThan(5);
    expect(
      new Set(retention.retained.map((call) => call.at.getTime())),
    ).toEqual(new Set([Date.UTC(2026, 10, 22, 12, 0, 1)]));
  });
});
