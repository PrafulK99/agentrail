import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';

import { journeyLinkingObserverPlugin } from '../../src/plugins/journey-linking-observer.js';

describe('independent linking observation', () => {
  // Fails if the observer requires an Inngest event, repeats the first page,
  // reports a failed read as healthy, or leaves its timer running on close.
  it('observes without Inngest, pages, reports a failure, and stops on close', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const records: { msg?: string }[] = [];
    const app = Fastify({
      loggerInstance: pino(
        {},
        {
          write: (line) => {
            records.push(JSON.parse(line) as { msg?: string });
          },
        },
      ),
    });
    const asked: (string | null)[] = [];
    const checkIns: string[] = [];
    const errors: unknown[] = [];
    const failure = new Error('database unavailable');
    await app.register(journeyLinkingObserverPlugin, {
      environment: 'test',
      intervalMs: 10,
      health: {
        page: (after) => {
          asked.push(after);
          if (asked.length === 2) return Promise.reject(failure);
          return Promise.resolve({
            after: 'next-workspace',
            sampledWorkspaces: 1,
            oldestPendingSeconds: 3_600,
          });
        },
      },
      telemetry: {
        captureException: (error) => {
          errors.push(error);
        },
        startCheckIn: () => 'check-in',
        checkIn: (job) => {
          checkIns.push(job.monitor);
        },
        flush: () => Promise.resolve(true),
      },
    });
    try {
      await app.ready();
      await vi.advanceTimersByTimeAsync(20);
      expect(asked).toEqual([null, 'next-workspace', null]);
      expect(errors).toEqual([failure]);
      expect(
        records.filter((record) => record.msg === 'journey linking observed'),
      ).toHaveLength(2);
      expect(checkIns).toEqual([]);
      await app.close();
      await vi.advanceTimersByTimeAsync(30);
      expect(asked).toHaveLength(3);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });

  // Fails if database shutdown can race the outstanding observer query.
  it('waits for the observation already running before closing', async () => {
    const app = Fastify();
    let finish: () => void = () => {
      throw new Error('No pending observation');
    };
    const query = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let started = false;
    await app.register(journeyLinkingObserverPlugin, {
      environment: 'test',
      health: {
        page: async () => {
          started = true;
          await query;
          return { after: null, sampledWorkspaces: 0, oldestPendingSeconds: 0 };
        },
      },
      telemetry: {
        captureException: () => undefined,
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(true),
      },
    });
    await app.ready();
    expect(started).toBe(true);
    let closed = false;
    const closing = app.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    finish();
    await closing;
    expect(closed).toBe(true);
  });
});
