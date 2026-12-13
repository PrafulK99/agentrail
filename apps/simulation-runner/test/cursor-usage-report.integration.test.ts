import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { usageReporter } from '../images/cursor/driver/usage-report.ts';

/**
 * Cursor's turn usage, sent to the run's base URL at the gateway: again while
 * the gateway cannot take it, never again once it refuses it. The turn is
 * the one measured in the run image on 2026-11-21.
 */

const turn = {
  requestId: 'a1d821e7-1e11-44e2-8713-5c48d0f96db4',
  inputTokens: 5443,
  outputTokens: 495,
  cacheReadTokens: 4160,
  cacheWriteTokens: 0,
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

/** A gateway answering each post with the next status in `statuses`. */
async function gateway(statuses: readonly number[]) {
  const received: { url: string; body: unknown }[] = [];
  const server = createServer((incoming, outgoing) => {
    let text = '';
    incoming.setEncoding('utf8');
    incoming.on('data', (chunk: string) => (text += chunk));
    incoming.on('end', () => {
      received.push({ url: incoming.url ?? '', body: JSON.parse(text) });
      outgoing.writeHead(statuses[received.length - 1] ?? 500);
      outgoing.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = String((server.address() as AddressInfo).port);
  return { base: `http://127.0.0.1:${port}/r/run_token_synthetic_1`, received };
}

describe("sending a Cursor turn's usage", () => {
  // Fails if someone sends it once and drops it on a 5xx (that turn's spend
  // is lost), or keeps sending one the gateway refused.
  it.each([
    {
      name: 'is sent again until the gateway takes it',
      statuses: [503, 202],
      posts: 2,
    },
    {
      name: 'is not sent again once the gateway refuses it',
      statuses: [400],
      posts: 1,
    },
  ])('$name', async ({ statuses, posts }) => {
    const { base, received } = await gateway(statuses);

    await usageReporter({
      base,
      model: 'composer-2.5',
      note: () => undefined,
      backoffMs: 1,
    })(turn);

    expect(received).toEqual(
      Array.from({ length: posts }, () => ({
        url: '/r/run_token_synthetic_1/usage',
        body: { model: 'composer-2.5', ...turn },
      })),
    );
  });
});
