import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

import { createWorkersAiPersonaChat } from '../../../src/adapters/cloudflare/workers-ai-adapter.js';

/**
 * A persona call that ends without an answer says whose end it was: Workers
 * AI past our timeout, or the caller (the gateway, or the load balancer in
 * front of the API) closing the connection. Both read the same before, so a
 * prod timeout could not be placed. The server here never answers.
 */
async function silent<T>(use: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = createServer(() => {
    // Never answers.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await use(`http://127.0.0.1:${String(port)}/`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const QUESTION = {
  model: '@cf/google/gemma',
  system: 'system',
  user: 'user',
  // No rate limit is waited out here: the server never answers at all.
  answerBy: Date.now() + 600_000,
  onRefusal: () => undefined,
};

// Fails if someone folds the timeout back into "did not complete".
it('names our own timeout when Workers AI does not answer in time', async () => {
  await silent(async (baseUrl) => {
    const chat = createWorkersAiPersonaChat({
      accountId: 'account-test',
      apiToken: 'token-test',
      requestTimeoutMs: 100,
      baseUrl,
    });

    await expect(chat.reply(QUESTION)).rejects.toMatchObject({
      name: 'PersonaProviderError',
      failure: 'Workers AI did not answer within 0.1 s',
    });
  });
});

// Fails if someone reports a caller that went away as a Workers AI timeout.
it('names the caller when it stops waiting first', async () => {
  await silent(async (baseUrl) => {
    const chat = createWorkersAiPersonaChat({
      accountId: 'account-test',
      apiToken: 'token-test',
      requestTimeoutMs: 60_000,
      baseUrl,
    });
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 100);

    await expect(
      chat.reply({ ...QUESTION, signal: caller.signal }),
    ).rejects.toMatchObject({
      name: 'PersonaProviderError',
      failure:
        'the request to Workers AI was cancelled: the caller stopped waiting',
    });
  });
});

// Fails if someone reports the route's own deadline as a caller that went
// away: on the persona route that deadline starts first and always wins.
it('names the reason the caller gave when it ended the call', async () => {
  await silent(async (baseUrl) => {
    const chat = createWorkersAiPersonaChat({
      accountId: 'account-test',
      apiToken: 'token-test',
      requestTimeoutMs: 60_000,
      baseUrl,
    });
    const caller = new AbortController();
    setTimeout(
      () =>
        caller.abort(
          new Error("Request timed out after 330000 ms on route '/persona'"),
        ),
      100,
    );

    await expect(
      chat.reply({ ...QUESTION, signal: caller.signal }),
    ).rejects.toMatchObject({
      failure:
        "the request to Workers AI was cancelled: Request timed out after 330000 ms on route '/persona'",
    });
  });
});
