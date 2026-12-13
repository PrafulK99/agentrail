import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

import { createAnthropicPersonaChooser } from '../../../src/adapters/models/anthropic-messages.js';
import { ModelProviderError } from '../../../src/ports/model-client.js';

/**
 * The persona's chooser, Claude Haiku through the Anthropic client, against a
 * local server that refuses first and then replays Claude's captured answer
 * for mailer.test (`fixtures/anthropic/company-category/mailer.example.json`).
 * The 429's body is synthetic, in the shape Anthropic's errors page gives
 * for `rate_limit_error`. Normal CI never calls a provider.
 */

const CAPTURED = readFileSync(
  new URL(
    '../../fixtures/anthropic/company-category/mailer.example.json',
    import.meta.url,
  ),
  'utf8',
);
const RATE_LIMITED = JSON.stringify({
  type: 'error',
  error: {
    type: 'rate_limit_error',
    message: 'Number of request tokens has exceeded your per-minute rate limit',
  },
});

/** A local server answering each request with the next of `answers`. */
async function answering(
  answers: readonly {
    status: number;
    body: string;
    headers?: Record<string, string>;
  }[],
) {
  let asked = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      response.writeHead(answer?.status ?? 500, {
        'content-type': 'application/json',
        ...answer?.headers,
      });
      response.end(answer?.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    chooser: createAnthropicPersonaChooser({
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    }),
    asked: () => asked,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const question = {
  model: 'claude-haiku-5-5',
  system: 'Choose.',
  user: 'The agent asked something.',
};

// Fails if someone stops waiting out Anthropic's rate limit for the
// persona's chooser (Sentry: a 429 ended the persona's answer), or stops
// telling the route of the refusal it waited past.
it("waits out Anthropic's 429 by its retry-after, says so, and answers", async () => {
  const replay = await answering([
    { status: 429, body: RATE_LIMITED, headers: { 'retry-after': '1' } },
    { status: 200, body: CAPTURED },
  ]);
  const refusals: ModelProviderError[] = [];
  try {
    const reply = await replay.chooser.ask({
      ...question,
      answerBy: Date.now() + 30_000,
      onRefusal: (refusal) => refusals.push(refusal as ModelProviderError),
    });
    expect(reply.text).toBe(
      (JSON.parse(CAPTURED) as { content: { text: string }[] }).content[0]
        ?.text,
    );
  } finally {
    await replay.close();
  }
  expect(replay.asked()).toBe(2);
  expect(refusals).toHaveLength(1);
  expect(refusals[0]).toMatchObject({ status: 429, retriable: true });
});

// Fails if someone stops passing the route's deadline to the chooser's wait:
// the agent would get the route's timeout instead of Anthropic's refusal.
it("answers with the 429 at once when Anthropic's wait would not end before the deadline", async () => {
  const replay = await answering([
    { status: 429, body: RATE_LIMITED, headers: { 'retry-after': '30' } },
    { status: 200, body: CAPTURED },
  ]);
  const refusals: unknown[] = [];
  try {
    const failure = await replay.chooser
      .ask({
        ...question,
        answerBy: Date.now() + 5_000,
        onRefusal: (refusal) => refusals.push(refusal),
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(ModelProviderError);
    expect(failure).toMatchObject({ status: 429 });
  } finally {
    await replay.close();
  }
  expect(replay.asked()).toBe(1);
  expect(refusals).toHaveLength(0);
});

// Fails if someone waits out Anthropic's spend limit, which no wait clears:
// every persona call would hold its route to the deadline before failing.
// The body is synthetic, as the credential gateway reads it.
it("answers with Anthropic's spend-limit 429 at once", async () => {
  const replay = await answering([
    {
      status: 429,
      body: JSON.stringify({
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: 'You have reached your specified API usage limits.',
          details: { error_code: 'enforced_spend_limit_reached' },
        },
      }),
      headers: { 'retry-after': '1' },
    },
    { status: 200, body: CAPTURED },
  ]);
  const refusals: unknown[] = [];
  try {
    const failure = await replay.chooser
      .ask({
        ...question,
        answerBy: Date.now() + 30_000,
        onRefusal: (refusal) => refusals.push(refusal),
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(ModelProviderError);
    expect(failure).toMatchObject({ status: 429 });
  } finally {
    await replay.close();
  }
  expect(replay.asked()).toBe(1);
  expect(refusals).toHaveLength(0);
});
