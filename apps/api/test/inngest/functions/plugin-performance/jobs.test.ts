import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { createPerformanceProjectionFunction } from '../../../../src/inngest/functions/plugin-performance/project.js';
import { createPerformanceLagFunction } from '../../../../src/inngest/functions/plugin-performance/sweep.js';
import {
  PERFORMANCE_EVIDENCE_ARRIVED,
  type PerformanceProjectionService,
} from '../../../../src/modules/plugin-performance/index.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
const scope = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const client = () =>
  new Inngest({ id: 'performance-test', logger: pino({ enabled: false }) });
function service() {
  return {
    pendingWorkspaces: vi
      .fn<PerformanceProjectionService['pendingWorkspaces']>()
      .mockResolvedValue([]),
    enqueueDue: vi
      .fn<PerformanceProjectionService['enqueueDue']>()
      .mockResolvedValue(undefined),
    lag: vi
      .fn<PerformanceProjectionService['lag']>()
      .mockResolvedValue({ oldestAt: null, seconds: 0 }),
    project: vi
      .fn<PerformanceProjectionService['project']>()
      .mockResolvedValue({ kind: 'up-to-date' }),
  };
}
describe('independent performance jobs', () => {
  // Fails if the job stops after one deadline page just because no ingest work remains.
  it('drains limited and quiet deadline batches through fresh projections before stopping', async () => {
    const performance = service();
    vi.mocked(performance.project)
      .mockResolvedValueOnce({ kind: 'limited', runId: scope.orgId })
      .mockResolvedValueOnce({
        kind: 'projected',
        runId: scope.orgId,
        attempts: 100,
      })
      .mockResolvedValueOnce({
        kind: 'projected',
        runId: scope.workspaceId,
        attempts: 20,
      });
    const { error, result } = await new InngestTestEngine({
      function: createPerformanceProjectionFunction(
        client(),
        performance,
        createNoopTelemetry(),
      ),
    }).execute({
      events: [
        {
          name: PERFORMANCE_EVIDENCE_ARRIVED,
          data: { schemaVersion: 1, ...scope },
        },
      ],
    });
    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'up-to-date' });
    expect(performance.enqueueDue).toHaveBeenCalledTimes(4);
    expect(performance.project).toHaveBeenCalledTimes(4);
  });
  // Fails if lag monitoring depends on a successful projector or fails to report stalled work.
  it('reports stale work independently and keeps an external missed-check-in monitor alive', async () => {
    const performance = service();
    vi.mocked(performance.lag).mockResolvedValue({
      oldestAt: '2026-11-10T12:00:00Z',
      seconds: 901,
    });
    const telemetry = {
      ...createNoopTelemetry(),
      captureException: vi.fn(),
      startCheckIn: () => 'check-in',
      checkIn: vi.fn(),
    };
    const { error, result } = await new InngestTestEngine({
      function: createPerformanceLagFunction(client(), performance, telemetry),
    }).execute({ events: [{ name: 'inngest/scheduled.timer', data: {} }] });
    expect(error).toBeUndefined();
    expect(result).toEqual({ oldestAt: '2026-11-10T12:00:00Z', seconds: 901 });
    expect(telemetry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'PerformanceProjectionLagError' }),
      expect.any(Object),
    );
    expect(telemetry.checkIn).toHaveBeenCalledWith(
      {
        monitor: 'plugin-performance-lag',
        crontab: '*/5 * * * *',
      },
      'check-in',
    );
    expect(performance.project).not.toHaveBeenCalled();
  });
});
