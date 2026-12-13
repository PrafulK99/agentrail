import { createServer } from 'node:net';

import { describe, expect, it } from 'vitest';

import { CdpConnectError } from '../images/base/driver/cdp.ts';
import { readState } from '../images/base/setup/restore-state.ts';

/** A port that was just free: nothing listens on it. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((listening) => {
    server.listen(0, '127.0.0.1', listening);
  });
  const address = server.address();
  await new Promise<void>((closed) => {
    server.close(() => closed());
  });
  if (address === null || typeof address === 'string')
    throw new Error('the server had no port');
  return address.port;
}

describe('reading the browser state', () => {
  it('is a connect error, which the recorder notes, when the browser is gone', async () => {
    await expect(
      readState({
        cdpEndpoint: `http://127.0.0.1:${String(await closedPort())}`,
      }),
    ).rejects.toBeInstanceOf(CdpConnectError);
  });
});
