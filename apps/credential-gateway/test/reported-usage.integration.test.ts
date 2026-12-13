import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * What an image says its agent's turn spent (Cursor's print-mode result
 * line), taken on `POST /r/<token>/usage` and sent on as a usage report under
 * the turn's own request id. The body is the one Cursor's driver sends; the
 * ids and counts are from the turn measured in the run image on 2026-11-21.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';
const turn = {
  model: 'composer-2.5',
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
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

async function gateway() {
  const usage = recordingUsageSender();
  const server = createGatewayServer({
    secret,
    endpointFor: () => undefined,
    // A usage report needs neither an endpoint nor a key.
    credentials: { forProvider: () => undefined },
    sessions: createProviderSessions({
      headersTimeoutMs: 1_000,
      now: () => Date.now(),
    }),
    headersTimeoutMs: 1_000,
    usage: usage.sender,
    persona: {
      forward: () => {
        throw new Error('a usage report is never a persona question');
      },
    },
    logger: pino({ level: 'silent' }),
    now: () => Date.parse('2026-11-21T12:00:00.000Z'),
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return { base, usage };
}

const token = (signedWith = secret, provider = 'cursor') =>
  mintSimulationRunToken({
    secret: signedWith,
    executionId,
    provider,
    expiresAt: new Date(Date.now() + 60_000),
  });

const post = (url: string, body: unknown) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe("an image reporting its agent's turn", () => {
  // Fails if someone sends the report without the turn's request id (the
  // sender then mints a new id per post, and a resent turn counts twice), or
  // takes the execution or provider from anywhere but the token.
  it('is sent on under its request id, for the execution and provider its token names, however often it arrives', async () => {
    const { base, usage } = await gateway();
    const url = `${base}/r/${token()}/usage`;

    const answers = [await post(url, turn), await post(url, turn)];

    expect(answers.map((answer) => answer.status)).toEqual([202, 202]);
    expect(usage.callIds).toEqual([turn.requestId, turn.requestId]);
    expect(usage.reports).toEqual(
      Array.from({ length: 2 }, () => ({
        executionId,
        provider: 'cursor',
        model: 'composer-2.5',
        inputTokens: 5443,
        outputTokens: 495,
        cacheReadTokens: 4160,
        cacheWriteTokens: 0,
        reasoningTokens: null,
        answeredAt: '2026-11-21T12:00:00.000Z',
        completed: false,
      })),
    );
  });

  // Fails if someone sends a report before its token is admitted, sends on a
  // body the control plane would refuse, or lets an agent whose usage this
  // gateway reads add to it in its own words.
  it.each([
    {
      name: 'a run token for a provider whose answers are read',
      path: (base: string) => `${base}/r/${token(secret, 'anthropic')}/usage`,
      body: turn,
      status: 404,
    },
    {
      name: 'a token this gateway did not sign',
      path: (base: string) =>
        `${base}/r/${token('another-secret-of-at-least-32-chars!!')}/usage`,
      body: turn,
      status: 401,
    },
    {
      name: 'a body that is not a turn',
      path: (base: string) => `${base}/r/${token()}/usage`,
      body: { ...turn, requestId: 'not-a-uuid' },
      status: 400,
    },
  ])('refuses $name and sends nothing', async ({ path, body, status }) => {
    const { base, usage } = await gateway();

    const answer = await post(path(base), body);

    expect(answer.status).toBe(status);
    expect(usage.reports).toEqual([]);
  });
});
