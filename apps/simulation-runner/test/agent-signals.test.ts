import { describe, expect, it } from 'vitest';

import { AgentSignals } from '../images/base/driver/signal-queue.ts';

describe("an adapter's signals", () => {
  it('end with a failing source’s error while another source is still going', async () => {
    // Fails if someone makes the signals wait for every source again: a
    // source that never ends -- OpenCode's stdout, read for its server's
    // life -- would hold a failed session setup back from the driver, and
    // the run would wait until its budget ran out.
    const signals = new AgentSignals();
    signals.run(() => new Promise<void>(() => undefined));
    signals.push({ kind: 'output', line: 'printed before the failure' });
    signals.run(() =>
      Promise.reject(new Error('opencode answered its new session with 500')),
    );

    const read: unknown[] = [];
    await expect(
      (async () => {
        for await (const signal of signals.read()) read.push(signal);
      })(),
    ).rejects.toThrow('opencode answered its new session with 500');
    // What was pushed before the failure is still relayed.
    expect(read).toEqual([
      { kind: 'output', line: 'printed before the failure' },
    ]);
  });
});
