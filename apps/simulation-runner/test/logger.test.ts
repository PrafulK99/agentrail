import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { createRunnerLogger } from '../src/observability/logger.js';

describe("the runner's log", () => {
  // What is logged is what CloudWatch keeps and what Sentry Logs receives,
  // and an agent's output can repeat the gateway URL its run token is in.
  it('never holds a run token, even inside an error it logs', () => {
    const lines: string[] = [];
    const logger = createRunnerLogger(
      { runnerId: 'runner-a/boot-1' },
      'info',
      new Writable({
        write(chunk, _encoding, callback) {
          lines.push((chunk as Buffer).toString());
          callback();
        },
      }),
    );

    logger.error(
      {
        err: new Error(
          'the agent stopped: POST https://gateway.test/r/run-token-secret/v1/messages answered 502',
        ),
      },
      'a run could not start',
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('run-token-secret');
    expect(lines[0]).toContain('/r/[run token]/v1/messages');
  });
});
