import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createReadinessDueScansFunction } from '../../../../src/inngest/functions/agent-readiness/due-scans.js';
import type { Telemetry } from '../../../../src/observability/reporter.js';

const SCAN_ID = '019a0000-0000-7000-8000-0000000000bb';
const JOURNEY_ID = '019a0000-0000-7000-8000-0000000000aa';
const STALLED_ID = '019a0000-0000-7000-8000-0000000000cc';

describe('the hourly readiness job', () => {
  // Fails if someone starts the journeys before the silent scans are
  // reported, as `runHourly` once did: a send that fails then throws before
  // the reports, and the retry, finding no scan left to end, succeeds, so no
  // one ever hears of the silent scan.
  it('reports a silent scan when the journeys beside the scans cannot be started', async () => {
    const reported: unknown[] = [];
    const telemetry: Telemetry = {
      captureException: (error, context) => {
        reported.push({ error, context });
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    };
    const sendError = new Error('Inngest refused the events');

    const { error } = await new InngestTestEngine({
      function: createReadinessDueScansFunction(
        new Inngest({ id: 'due-scans-test', logger: pino({ enabled: false }) }),
        {
          stalledScoring: () => Promise.resolve([]),
          runHourly: () =>
            Promise.resolve({
              endedSilent: [SCAN_ID],
              queued: 0,
              queuedCompanies: 1,
              journeyIds: [JOURNEY_ID],
              endedJourneys: 0,
            }),
        },
        telemetry,
        { send: () => Promise.reject(sendError) },
      ),
    }).execute();

    expect(reported).toMatchObject([
      {
        error: { name: 'ReadinessScanSilentError' },
        context: { scanId: SCAN_ID },
      },
    ]);
    expect(error).toMatchObject({ message: sendError.message });
  });

  // Fails if someone stops sending a stalled scan's scoring again, sends it
  // before the silent scans are reported, or sends it without a word: a scan
  // Inngest never scored held its workspace's place for four days unseen.
  it('sends a stalled scan to scoring again after the silent scans are reported, and reports it', async () => {
    const reported: Array<{ error: Error }> = [];
    const telemetry: Telemetry = {
      captureException: (error) => {
        reported.push({ error: error as Error });
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    };
    const stalled = {
      schemaVersion: 1 as const,
      owner: 'public' as const,
      scanId: STALLED_ID,
    };

    const { ctx } = await new InngestTestEngine({
      function: createReadinessDueScansFunction(
        new Inngest({ id: 'due-scans-test', logger: pino({ enabled: false }) }),
        {
          stalledScoring: (page) =>
            Promise.resolve(page.owner === 'public' ? [stalled] : []),
          runHourly: () =>
            Promise.resolve({
              endedSilent: [SCAN_ID],
              queued: 0,
              queuedCompanies: 0,
              journeyIds: [],
              endedJourneys: 0,
            }),
        },
        telemetry,
      ),
    }).execute();

    expect(ctx.step.sendEvent).toHaveBeenCalledWith('resend-scoring-public-0', [
      { name: 'agent-readiness/scan.reported', data: stalled },
    ]);
    expect(reported.map(({ error }) => error.name)).toEqual([
      'ReadinessScanSilentError',
      'ReadinessScoringStalledError',
    ]);
  });
});
