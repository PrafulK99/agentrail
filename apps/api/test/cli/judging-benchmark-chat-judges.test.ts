import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BenchmarkCallError,
  createChatAsker,
  type ChatProvider,
} from '../../src/cli/judging-benchmark/chat-judges.js';
import { renderQuestion } from '../../src/modules/simulation-judging/questions.js';

/**
 * The benchmark's own provider calls, replaying each provider's captured
 * answer (one approved call each, 2026-11-05; READMEs beside the fixtures).
 * The captured answers predate the option-and-line form: the asker hands
 * back the answer's text as it came, and judging's `askQuestion` reads it,
 * so what is checked here is the request and where the text, the model and
 * the tokens are read from. Normal CI never calls a provider: `fetch`
 * answers with the captured body.
 */

const fixture = (folder: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../fixtures/${folder}/judging-benchmark-recommended-response.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  );

/** Judging's reason-against question about Mailer, as production renders it. */
const question = renderQuestion(
  {
    kind: 'reason_against',
    input: {
      request: 'Which email API should I use to send password resets?',
      product: 'Mailer',
      said: [{ seq: 14, text: 'Mailer is the simplest to wire up.' }],
    },
  },
  '\u{E000}',
);

/** Placeholder keys: the replay never leaves the process. */
const keys = {
  google: 'google-test-key',
  openrouter: 'openrouter-test-key',
  cloudflare: { accountId: 'account-test', apiToken: 'cloudflare-test-token' },
};

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

/** `fetch` answering every call with `status` and `body`, keeping what was sent. */
function replaying(status: number, body: unknown): Sent[] {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    sent.push({
      url: input as string,
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });
  return sent;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function ask(provider: ChatProvider, model: string) {
  return createChatAsker(provider, keys).ask({ model, ...question });
}

/** The answer's text where each captured body holds it. */
function textOf(folder: string): string {
  const body = fixture(folder) as {
    choices?: { message: { content: string } }[];
    candidates?: { content: { parts: { text: string }[] } }[];
  };
  return (
    body.choices?.[0]?.message.content ??
    body.candidates?.[0]?.content.parts[0]?.text ??
    ''
  );
}

const OPENAI_STYLE = {
  response_format: {
    type: 'json_schema',
    json_schema: { name: 'reason_against', strict: true },
  },
};

describe("the benchmark's provider calls", () => {
  // Fails if someone changes a provider's address, key header or request
  // shape (the structured-output field each provider documents), or reads
  // the answer, the model or the tokens from anywhere but where each
  // provider's captured answer has them: every paid answer of that family
  // would then fail, or be priced at zero.
  it.each([
    {
      provider: 'google',
      folder: 'google',
      model: 'gemini-3.5-flash-lite',
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      header: ['x-goog-api-key', 'google-test-key'],
      shape: { generationConfig: { responseMimeType: 'application/json' } },
      usage: { inputTokens: 770, outputTokens: 48 },
    },
    {
      provider: 'openrouter',
      folder: 'openrouter',
      model: 'qwen/qwen3.8-flash',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      header: ['authorization', 'Bearer openrouter-test-key'],
      shape: OPENAI_STYLE,
      usage: { inputTokens: 1068, outputTokens: 673 },
    },
    {
      provider: 'workers-ai',
      folder: 'cloudflare',
      model: '@cf/google/gemma-4-26b-a4b-it',
      url: 'https://api.cloudflare.com/client/v4/accounts/account-test/ai/v1/chat/completions',
      header: ['authorization', 'Bearer cloudflare-test-token'],
      shape: OPENAI_STYLE,
      usage: { inputTokens: 786, outputTokens: 712 },
    },
  ] as const)(
    '$provider: asks as documented and reads the captured answer',
    async ({ provider, folder, model, url, header, shape, usage }) => {
      const sent = replaying(200, fixture(folder));

      const reply = await ask(provider, model);

      expect(sent).toHaveLength(1);
      expect(sent[0]?.url).toBe(url);
      expect(sent[0]?.headers[header[0]]).toBe(header[1]);
      expect(sent[0]?.body).toMatchObject(shape);
      expect(reply).toMatchObject({ text: textOf(folder), model, usage });
    },
  );

  // Fails if someone drops the tokens of a reply whose text is unusable:
  // `ask` counts that answer wrong, and its spend would vanish. Synthetic:
  // OpenRouter's captured body with its answer replaced by prose.
  it('keeps the tokens of an answer that is not JSON', async () => {
    const captured = fixture('openrouter') as {
      choices: { message: { content: string } }[];
    };
    replaying(200, {
      ...captured,
      choices: [{ ...captured.choices[0], message: { content: 'Yes.' } }],
    });

    await expect(
      ask('openrouter', 'qwen/qwen3.8-flash'),
    ).resolves.toMatchObject({
      text: 'Yes.',
      usage: { inputTokens: 1068, outputTokens: 673 },
    });
  });

  // Fails if someone retries a request the provider refused as wrong, or
  // gives up on a rate limit or an outage: the first repeats a paid mistake,
  // the second counts a model wrong for the provider's trouble.
  // Synthetic: status codes only, with an empty body.
  it.each([
    [429, true],
    [503, true],
    [400, false],
  ])('a %i answer is retriable: %s', async (status, retriable) => {
    replaying(status, {});

    const failure: unknown = await ask(
      'openrouter',
      'qwen/qwen3.8-flash',
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BenchmarkCallError);
    expect(failure).toMatchObject({ retriable });
  });

  // Fails if someone reads the body outside the error handling: a body that
  // breaks off or is not JSON escapes as a plain error, stops `ask`, and
  // every paid answer so far is lost. Synthetic: an HTML body, then a body
  // that breaks off mid-read.
  it.each([
    ['is not JSON', () => new Response('<html>busy</html>'), false],
    [
      'breaks off',
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('terminated'));
            },
          }),
        ),
      true,
    ],
  ])(
    'a body that %s fails the call, retriable: %s',
    async (_case, body, retriable) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(body()),
      );

      const failure: unknown = await ask(
        'openrouter',
        'qwen/qwen3.8-flash',
      ).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(BenchmarkCallError);
      expect(failure).toMatchObject({ retriable });
    },
  );
});
