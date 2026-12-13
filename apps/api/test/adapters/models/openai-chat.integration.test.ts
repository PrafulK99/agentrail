import { createServer, type IncomingHttpHeaders } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { SummaryFacts } from '@agentrail/agent-readiness';
import { expect, it } from 'vitest';

import { createOpenAiChatClient } from '../../../src/adapters/models/openai-chat.js';
import {
  createProductTermWriter,
  createSummaryWriter,
} from '../../../src/adapters/models/readiness-writers.js';
import { ModelProviderError } from '../../../src/ports/model-client.js';
import { SummaryProviderError } from '../../../src/ports/readiness-summary.js';
import { PRODUCT_TERM_OUTPUT_SCHEMA } from '../../../src/prompts/readiness-product-term/prompt.js';
import { SUMMARY_SYSTEM } from '../../../src/prompts/readiness-summary/instructions.js';

/**
 * The router's chat-completions client, for OpenAI and for Azure OpenAI,
 * replaying GPT-6 Luna's captured answer (`fixtures/openai/summary-response.json`,
 * 2026-10-11) from a local server. Normal CI never calls a provider. Azure's
 * answers here are synthetic, in the shape Azure documents: none has been
 * captured yet.
 */

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../fixtures/openai/${name}`, import.meta.url),
      'utf8',
    ),
  );

interface Received {
  url: string | undefined;
  headers: IncomingHttpHeaders;
  body: unknown;
}

/** A local server answering every request with `status` and `body`. */
async function answering(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      received.push({
        url: request.url,
        headers: request.headers,
        body: JSON.parse(text) as unknown,
      });
      response.writeHead(status, {
        'content-type': 'application/json',
        ...headers,
      });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const facts = fixture('summary-facts.json') as SummaryFacts;

// Fails if someone changes the request away from the one the summary lab
// measured (path, key, model, instructions, the facts as JSON, no other
// parameter), or reads the sentence from anywhere but the one choice's message.
it("asks for the summary as the lab did, and reads the sentence from OpenAI's captured answer", async () => {
  const replay = await answering(200, fixture('summary-response.json'), {
    'x-request-id': 'req_replay',
  });
  try {
    const sentence = await createSummaryWriter(
      createOpenAiChatClient({
        provider: 'openai',
        baseUrl: `${replay.origin}/v1/`,
        apiKey: 'test-key',
        requestTimeoutMs: 5_000,
      }),
    ).write('gpt-6-luna', facts);

    expect(sentence).toBe(
      'The site is strongest in agent discovery, with an AI crawler policy in robots.txt, but misses checks for schema type breadth and content without JavaScript.',
    );
  } finally {
    await replay.close();
  }
  expect(replay.received).toHaveLength(1);
  expect(replay.received[0]?.url).toBe('/v1/chat/completions');
  expect(replay.received[0]?.headers.authorization).toBe('Bearer test-key');
  expect(replay.received[0]?.body).toEqual({
    model: 'gpt-6-luna',
    messages: [
      { role: 'system', content: SUMMARY_SYSTEM },
      { role: 'user', content: JSON.stringify(facts) },
    ],
  });
});

// Fails if someone sends Azure's key the way OpenAI's goes (Azure's v1 API
// reads it from `api-key`), drops the resource's path from the address, stops
// constraining a JSON answer with strict structured output (an answer of
// any shape could then arrive), or reads the answer back wrongly.
it("asks Azure at the resource's v1 path with its key header, for a strict JSON answer", async () => {
  const replay = await answering(
    200,
    {
      model: 'gpt-6.1-terra',
      choices: [
        {
          finish_reason: 'stop',
          message: { content: '{"term":"email API"}', refusal: null },
        },
      ],
    },
    { 'apim-request-id': 'azure-req' },
  );
  try {
    expect(
      await createProductTermWriter(
        createOpenAiChatClient({
          provider: 'azure',
          baseUrl: `${replay.origin}/openai/v1/`,
          apiKey: 'azure-key',
          requestTimeoutMs: 5_000,
        }),
      ).write('gpt-6.1-terra', {
        company: 'mailer',
        title: 'Mailer · Email for developers',
        text: 'Mailer is the email API for developers.',
      }),
    ).toEqual({ model: 'gpt-6.1-terra', term: 'email API' });
  } finally {
    await replay.close();
  }
  expect(replay.received).toHaveLength(1);
  expect(replay.received[0]?.url).toBe('/openai/v1/chat/completions');
  expect(replay.received[0]?.headers['api-key']).toBe('azure-key');
  expect(replay.received[0]?.headers.authorization).toBeUndefined();
  expect(replay.received[0]?.body).toMatchObject({
    model: 'gpt-6.1-terra',
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'product_term',
        schema: PRODUCT_TERM_OUTPUT_SCHEMA,
        strict: true,
      },
    },
  });
});

// Fails if someone changes which statuses are worth asking again (the
// scoring job retries only those) -- above all if Azure's content filter
// refusing a homepage became retriable, asked again on every attempt of
// every scan of that site -- drops the request id from the failure, drops
// the error type and code, or keeps the provider's error message, which can
// quote the key that was sent. OpenAI's 401 is captured
// (`fixtures/openai/invalid-key-response.json`, 2026-10-19, a deliberately
// invalid key); the rest are synthetic.
it.each([
  {
    provider: 'openai' as const,
    status: 401,
    body: fixture('invalid-key-response.json'),
    retriable: false,
    failure: 'OpenAI answered 401 invalid_request_error invalid_api_key',
  },
  {
    provider: 'openai' as const,
    status: 400,
    body: { error: { message: 'refused' } },
    retriable: false,
    failure: 'OpenAI answered HTTP 400',
  },
  {
    provider: 'openai' as const,
    status: 429,
    body: { error: { message: 'refused' } },
    retriable: true,
    failure: 'OpenAI answered HTTP 429',
  },
  {
    provider: 'openai' as const,
    status: 503,
    body: { error: { message: 'refused' } },
    retriable: true,
    failure: 'OpenAI answered HTTP 503',
  },
  {
    provider: 'azure' as const,
    status: 400,
    body: {
      error: {
        message:
          "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.",
        type: null,
        param: 'prompt',
        code: 'content_filter',
        status: 400,
      },
    },
    retriable: false,
    failure: 'Azure OpenAI answered 400 content_filter',
  },
  {
    provider: 'azure' as const,
    status: 429,
    body: { error: { code: '429', message: 'Rate limit is exceeded.' } },
    retriable: true,
    failure: 'Azure OpenAI answered 429 429',
  },
])(
  'reports $provider HTTP $status as a failure, retriable: $retriable',
  async ({ provider, status, body, retriable, failure: said }) => {
    const replay = await answering(status, body, {
      'x-request-id': 'req_failed',
    });
    try {
      const failure = await createSummaryWriter(
        createOpenAiChatClient({
          provider,
          baseUrl: `${replay.origin}/v1/`,
          apiKey: 'test-key',
          requestTimeoutMs: 5_000,
        }),
      )
        .write('gpt-6-luna', facts)
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
      expect(failure).toBeInstanceOf(SummaryProviderError);
      expect(failure).toMatchObject({
        provider,
        retriable,
        status,
        failure: said,
        providerRef: 'req_failed',
      });
      expect(failure).toHaveProperty(
        'message',
        expect.not.stringContaining('sk-argus'),
      );
    } finally {
      await replay.close();
    }
  },
);

// Fails if someone reads a withheld answer as an answer, or lets it be asked
// again: Azure's filter withholding the answer, a refusal, an answer cut off
// part-way (it would be saved as the scan's summary) and an empty one all
// arrive as a successful response, and asking again gives the same.
it.each([
  {
    choice: { finish_reason: 'content_filter', message: { content: null } },
    failure: "Azure OpenAI's content filter withheld the answer",
  },
  {
    choice: {
      finish_reason: 'stop',
      message: { content: null, refusal: 'I cannot help with that.' },
    },
    failure: 'the model declined to answer',
  },
  {
    choice: {
      finish_reason: 'length',
      message: { content: 'The site is strongest in agent discovery, with' },
    },
    failure: 'no answer in the response (finish reason length)',
  },
  {
    choice: { finish_reason: 'stop', message: { content: '' } },
    failure: 'no answer in the response (finish reason stop)',
  },
])(
  'reports a successful response without an answer: $failure',
  async ({ choice, failure: said }) => {
    const replay = await answering(200, {
      model: 'gpt-6.1-terra',
      choices: [choice],
    });
    try {
      const failure = await createSummaryWriter(
        createOpenAiChatClient({
          provider: 'azure',
          baseUrl: `${replay.origin}/openai/v1/`,
          apiKey: 'azure-key',
          requestTimeoutMs: 5_000,
        }),
      )
        .write('gpt-6.1-terra', facts)
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
      expect(failure).toBeInstanceOf(SummaryProviderError);
      expect(failure).toMatchObject({
        provider: 'azure',
        retriable: false,
        failure: said,
      });
    } finally {
      await replay.close();
    }
  },
);

// Fails if someone sends the call with the client's timeout alone: a request
// that ended would leave the paid model call running until the timeout.
it('ends the call when the asker’s signal ends, long before the timeout', async () => {
  const server = createServer(() => {
    // Never answers.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const client = createOpenAiChatClient({
    provider: 'azure',
    baseUrl: `http://127.0.0.1:${String(port)}/openai/v1/`,
    apiKey: 'azure-key',
    requestTimeoutMs: 60_000,
  });
  const started = Date.now();
  try {
    await expect(
      client.ask({
        model: 'gpt-6-luna',
        system: 'system',
        user: 'user',
        signal: AbortSignal.timeout(100),
      }),
    ).rejects.toMatchObject({ name: 'ModelProviderError', retriable: true });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  expect(Date.now() - started).toBeLessThan(10_000);
});

// Fails if someone reads the prompt count as the fresh input (OpenAI's
// `prompt_tokens` holds the cached part too, so cached questions would be
// priced as fresh), drops the cache reads, or throws away the usage of an
// answer the client cannot use: a refusal is billed all the same.
it('reads the billed usage in one shape, from an answer and from one it cannot use', async () => {
  const usage = {
    prompt_tokens: 1_200,
    completion_tokens: 40,
    prompt_tokens_details: { cached_tokens: 1_000 },
  };
  const billed = {
    inputTokens: 200,
    outputTokens: 40,
    cacheReadTokens: 1_000,
    cacheWriteTokens: 0,
  };
  const question = { model: 'gpt-6-luna', system: 's', user: 'u' };
  const answered = await answering(
    200,
    {
      model: 'gpt-6-luna',
      usage,
      choices: [{ finish_reason: 'stop', message: { content: 'Email API' } }],
    },
    { 'x-request-id': 'req_answered' },
  );
  const refused = await answering(
    200,
    {
      model: 'gpt-6-luna',
      usage,
      choices: [
        {
          finish_reason: 'stop',
          message: { content: null, refusal: 'I cannot help with that.' },
        },
      ],
    },
    { 'x-request-id': 'req_refused' },
  );
  const client = (origin: string) =>
    createOpenAiChatClient({
      provider: 'azure',
      baseUrl: `${origin}/openai/v1/`,
      apiKey: 'azure-key',
      requestTimeoutMs: 5_000,
    });
  try {
    const reply = await client(answered.origin).ask(question);
    expect(reply.usage).toEqual(billed);

    const failure: unknown = await client(refused.origin)
      .ask(question)
      .catch((thrown: unknown) => thrown);
    expect(failure).toBeInstanceOf(ModelProviderError);
    expect((failure as ModelProviderError).answered).toEqual({
      model: 'gpt-6-luna',
      requestId: 'req_refused',
      usage: billed,
    });
  } finally {
    await answered.close();
    await refused.close();
  }
});

// Fails if someone stops marking an exhausted quota as the account's own
// refusal (Brand Vault research would take it as one failed question, go
// on and retire what its refused stages no longer read), or marks a rate
// limit as one. OpenAI documents `insufficient_quota` as a 429 with that
// type and code; both bodies are synthetic.
it.each([
  {
    body: {
      error: {
        message:
          'You exceeded your current quota, please check your plan and billing details.',
        type: 'insufficient_quota',
        param: null,
        code: 'insufficient_quota',
      },
    },
    accountRefusal: 'quota',
  },
  {
    body: {
      error: {
        message: 'Rate limit reached for requests',
        type: 'requests',
        param: null,
        code: 'rate_limit_exceeded',
      },
    },
    accountRefusal: null,
  },
])(
  'marks a 429 with $body.error.code as a refusal of the account: $accountRefusal',
  async ({ body, accountRefusal }) => {
    const replay = await answering(429, body);
    try {
      const failure = await createOpenAiChatClient({
        provider: 'openai',
        baseUrl: `${replay.origin}/v1/`,
        apiKey: 'test-key',
        requestTimeoutMs: 5_000,
      })
        .ask({ model: 'gpt-6-luna', system: 'Answer.', user: 'Hello.' })
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
      expect(failure).toBeInstanceOf(ModelProviderError);
      expect(failure).toMatchObject({ status: 429, accountRefusal });
    } finally {
      await replay.close();
    }
  },
);
