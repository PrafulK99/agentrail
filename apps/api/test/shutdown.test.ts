import { describe, expect, it } from 'vitest';
import { flushLogger } from '../src/server.js';

import { createShutdownHandler } from '../src/shutdown.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('shutdown lifecycle', () => {
  it('shares exactly one shutdown promise across repeated signals and closes each resource once', async () => {
    let appCloseCount = 0;
    let telemetryFlushCount = 0;
    let loggerFlushCount = 0;
    const shutdown = createShutdownHandler({
      closeApp: () => {
        appCloseCount += 1;
        return Promise.resolve();
      },
      flushTelemetry: () => {
        telemetryFlushCount += 1;
        return Promise.resolve(true);
      },
      flushLogger: () => {
        loggerFlushCount += 1;
        return Promise.resolve();
      },
    });

    const first = shutdown();
    const second = shutdown();

    expect(first).toBe(second);
    await Promise.all([first, second]);
    expect(appCloseCount).toBe(1);
    expect(telemetryFlushCount).toBe(1);
    expect(loggerFlushCount).toBe(1);
  });

  it('uses one total budget rather than a fresh timeout for each cleanup step', async () => {
    let telemetryBudget = 0;
    const shutdown = createShutdownHandler({
      budgetMs: 400,
      closeApp: () => delay(250),
      flushTelemetry: (remainingMs) => {
        telemetryBudget = remainingMs;
        return Promise.resolve(true);
      },
      flushLogger: () => Promise.resolve(),
    });

    await shutdown();

    expect(telemetryBudget).toBeGreaterThan(0);
    expect(telemetryBudget).toBeLessThan(400);
  });

  it('still flushes logs after a drain that exhausts its slice, and rejects', async () => {
    let loggerFlushCount = 0;
    // Budgets are kept well clear of the reserve so the assertion measures
    // behaviour rather than scheduler jitter on a loaded machine.
    const shutdown = createShutdownHandler({
      budgetMs: 400,
      closeApp: () => delay(1_000),
      flushTelemetry: () => Promise.resolve(true),
      flushLogger: () => {
        loggerFlushCount += 1;
        return Promise.resolve();
      },
    });

    await expect(shutdown()).rejects.toThrow('Shutdown budget exhausted');
    // The reserve exists so a slow drain cannot swallow the diagnostics that
    // explain why the shutdown was slow.
    expect(loggerFlushCount).toBe(1);
  });

  it('treats unsuccessful telemetry flush and cleanup errors as fatal shutdown failures', async () => {
    const failedTelemetry = createShutdownHandler({
      budgetMs: 100,
      closeApp: () => Promise.resolve(),
      flushTelemetry: () => Promise.resolve(false),
      flushLogger: () => Promise.resolve(),
    });
    const failedClose = createShutdownHandler({
      budgetMs: 100,
      closeApp: () => Promise.reject(new Error('close failed')),
      flushTelemetry: () => Promise.resolve(true),
      flushLogger: () => Promise.resolve(),
    });

    await expect(failedTelemetry()).rejects.toThrow('Telemetry flush failed');
    await expect(failedClose()).rejects.toThrow('close failed');
  });

  it('awaits Pino flush callbacks and propagates their failures', async () => {
    let callback: ((error?: Error) => void) | undefined;
    const logger = {
      flush: (done?: (error?: Error) => void) => {
        callback = done;
      },
    };
    const flushing = flushLogger(logger as never);

    let settled = false;
    void flushing.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    callback?.();
    await expect(flushing).resolves.toBeUndefined();

    const failed = flushLogger({
      flush: (done?: (error?: Error) => void) => done?.(new Error('flush')),
    } as never);
    await expect(failed).rejects.toThrow('flush');
  });
});
