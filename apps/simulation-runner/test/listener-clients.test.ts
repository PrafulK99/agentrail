import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Which client an exchange line names
 * (`images/base/network-proxy/listener_clients.py`), asked the way the addon
 * asks it: with the proxy input's map, the listener's spec and the sender's
 * address.
 */

const SCRIPT = resolve(
  import.meta.dirname,
  '..',
  'images/base/network-proxy/listener_clients.py',
);

function asked(questions: readonly Record<string, unknown>[]): unknown[] {
  const run = spawnSync('python3', ['-B', '-I', SCRIPT], {
    input: questions.map((question) => JSON.stringify(question)).join('\n'),
    encoding: 'utf8',
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return run.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
}

describe('the client an exchange line names', () => {
  const attempt = { 'regular@127.0.0.1:8082': 'browser' };

  it('is the name given for a listener, and the sender for every other', () => {
    expect(
      asked([
        {
          listenerClients: attempt,
          listener: 'regular@127.0.0.1:8082',
          peer: '127.0.0.1',
        },
        {
          listenerClients: attempt,
          listener: 'regular@127.0.0.1:8080',
          peer: '127.0.0.1',
        },
      ]),
    ).toEqual(['browser', '127.0.0.1']);
  });

  it("is the sender's address in a run, which names no listener", () => {
    expect(
      asked([
        {
          listenerClients: {},
          listener: 'transparent@8080',
          peer: '172.30.0.3',
        },
      ]),
    ).toEqual(['172.30.0.3']);
  });
});
