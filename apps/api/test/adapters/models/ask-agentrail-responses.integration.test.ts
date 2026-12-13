import { readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import {
  SUMMARY_REQUEST,
  createAskAgentrailResponsesModel,
} from '../../../src/adapters/models/ask-agentrail-responses.js';
import {
  AnswerReplyError,
  ConversationCompactionError,
  type ReplyRequest,
} from '../../../src/ports/ask-agentrail-model.js';

// Every Azure answer here is synthetic (fixtures/azure/ask-agentrail/README.md):
// written from the Responses API reference, never captured.

/** Synthetic: reasoning, three text deltas, then a function call. */
const STREAM = readFileSync(
  new URL(
    '../../fixtures/azure/ask-agentrail/stream-reasoning-text-function-call.sse',
    import.meta.url,
  ),
  'utf8',
);

/** Synthetic: compaction's non-streamed answer, with the summary. */
const SUMMARY = readFileSync(
  new URL(
    '../../fixtures/azure/ask-agentrail/summary-response.json',
    import.meta.url,
  ),
  'utf8',
);

/** One synthetic stream event, as the API sends it. */
function event(type: string, fields: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

type Answer = (response: ServerResponse) => void;

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** A model on a local server that answers each call with the next answer. */
async function azureAnswering(...answers: Answer[]) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (text += chunk));
    request.on('end', () => {
      received.push({
        path: request.url ?? '',
        headers: request.headers,
        body: JSON.parse(text) as Record<string, unknown>,
      });
      const answer = answers.shift();
      if (!answer) throw new Error('the model was asked once too often');
      answer(response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const model = createAskAgentrailResponsesModel({
    provider: 'azure',
    model: 'gpt-6.1-terra',
    baseUrl: `http://127.0.0.1:${String(port)}/openai/v1/`,
    apiKey: 'fixture-key',
  });
  return { model, received };
}

const sse =
  (body: string): Answer =>
  (response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(body);
  };

/** The stream in small slices, each its own write, as a real network delivers it. */
const sliced =
  (body: string, size: number): Answer =>
  (response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const slices =
      body.match(new RegExp(`[\\s\\S]{1,${String(size)}}`, 'g')) ?? [];
    const next = () => {
      const slice = slices.shift();
      if (slice === undefined) {
        response.end();
        return;
      }
      response.write(slice);
      setTimeout(next, 1);
    };
    next();
  };

const json =
  (
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ): Answer =>
  (response) => {
    response.writeHead(status, {
      'content-type': 'application/json',
      'apim-request-id': 'req_synthetic',
      ...headers,
    });
    response.end(body);
  };

const REQUEST: ReplyRequest = {
  maxTokens: 2_000,
  effort: 'medium',
  instructions: 'You are Agentrail.',
  tools: [
    {
      name: 'run_operation',
      description: 'Runs one catalog operation.',
      inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
    },
  ],
  messages: [
    {
      role: 'user',
      content: [{ type: 'text', text: 'Which tags do we have?' }],
    },
  ],
};

const quiet = {
  onText: () => Promise.resolve(),
  signal: new AbortController().signal,
};

describe("Ask Agentrail's Responses API adapter", () => {
  // Fails if someone drops a streamed piece, stores a call by its item id
  // rather than its call id (its result would answer no call), or maps a
  // finished call to anything but `tool_use` (the answer would stop after its
  // first call).
  it('streams the text, and keeps the call, the reasoning and the usage', async () => {
    const { model } = await azureAnswering(sse(STREAM));
    const pieces: string[] = [];

    const reply = await model.streamReply(REQUEST, {
      onText: (piece) => {
        pieces.push(piece);
        return Promise.resolve();
      },
      signal: new AbortController().signal,
    });

    expect(pieces.join('')).toBe('Let me look up your tags.');
    expect(reply).toEqual({
      stopped: false,
      content: [
        {
          type: 'reasoning',
          provider: 'azure',
          model: 'gpt-6.1-terra',
          item: {
            id: 'rs_synthetic_01',
            type: 'reasoning',
            summary: [],
            encrypted_content: 'gAAAAA-synthetic-encrypted-reasoning-01',
          },
        },
        { type: 'text', text: 'Let me look up your tags.' },
        {
          type: 'tool_use',
          id: 'call_synthetic_list_tags',
          name: 'run_operation',
          input: { name: 'tags_list', input: {} },
        },
      ],
      stopReason: 'tool_use',
      // The cached part of the input is split out, as Anthropic counts it.
      usage: {
        input_tokens: 1_104,
        output_tokens: 310,
        cache_read_input_tokens: 4_096,
        cache_creation_input_tokens: null,
      },
    });
  });

  // Fails if someone lets the provider keep the conversation, drops the
  // encrypted reasoning the next call reads, or sends the key the way OpenAI
  // takes it rather than Azure.
  it('asks Azure for a streamed reply it keeps nothing of', async () => {
    const { model, received } = await azureAnswering(sse(STREAM));

    await model.streamReply(REQUEST, quiet);

    const [call] = received;
    expect(call?.path).toBe('/openai/v1/responses');
    expect(call?.headers['api-key']).toBe('fixture-key');
    expect(call?.headers.authorization).toBeUndefined();
    expect(call?.body).toMatchObject({
      model: 'gpt-6.1-terra',
      instructions: 'You are Agentrail.',
      input: [{ role: 'user', content: 'Which tags do we have?' }],
      tools: [
        {
          type: 'function',
          name: 'run_operation',
          description: 'Runs one catalog operation.',
          parameters: REQUEST.tools[0]?.inputSchema,
          strict: false,
        },
      ],
      reasoning: { effort: 'medium' },
      max_output_tokens: 2_000,
      store: false,
      include: ['reasoning.encrypted_content'],
      stream: true,
    });
  });

  // Fails if someone treats the person's Stop as a provider failure, or keeps
  // anything of a stopped reply but the text the person read.
  it('keeps what arrived when the person stops the reply', async () => {
    const stop = new AbortController();
    const { model } = await azureAnswering((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      // Synthetic: one piece, then the stream stays open until the Stop.
      response.write(
        event('response.output_text.delta', {
          item_id: 'msg_synthetic',
          output_index: 0,
          content_index: 0,
          delta: 'Your last run quit because',
        }),
      );
    });

    const reply = await model.streamReply(REQUEST, {
      onText: () => {
        stop.abort();
        return Promise.resolve();
      },
      signal: stop.signal,
    });

    expect(reply).toEqual({
      stopped: true,
      content: [{ type: 'text', text: 'Your last run quit because' }],
      stopReason: null,
      usage: null,
    });
  });

  // Fails if someone stops retrying a busy provider before the reply starts:
  // a 429 would fail the person's answer that a second call would write.
  it('asks again when Azure is busy, before any of the reply has arrived', async () => {
    const { model, received } = await azureAnswering(
      json(429, '{"error":{"type":null,"code":"429"}}', { 'retry-after': '0' }),
      sse(STREAM),
    );

    const reply = await model.streamReply(REQUEST, quiet);

    expect(received).toHaveLength(2);
    expect(reply.stopped).toBe(false);
  });

  // Fails if someone retries a request that describes itself (the content
  // filter refusing the question), or puts the provider's message -- which
  // can quote the request -- into the failure.
  it('fails at once, by status and code, when Azure refuses the request', async () => {
    const { model, received } = await azureAnswering(
      json(
        400,
        JSON.stringify({
          error: {
            message: 'Filtered. The prompt was: Which tags do we have?',
            type: null,
            code: 'content_filter',
          },
        }),
      ),
    );

    const error = await model
      .streamReply(REQUEST, quiet)
      .catch((caught: unknown) => caught);

    expect(received).toHaveLength(1);
    expect(error).toBeInstanceOf(AnswerReplyError);
    expect(error).toMatchObject({
      provider: 'azure',
      retriable: false,
      status: 400,
      providerRef: 'req_synthetic',
      failure: 'Azure OpenAI answered 400 content_filter',
    });
    expect((error as Error).message).not.toContain('Which tags');
  });

  // Fails if someone reads a failure inside the stream as an ending, which
  // would save an empty reply as a finished answer.
  it('fails the reply when Azure fails it mid-stream, retriable for a server error', async () => {
    const { model } = await azureAnswering(
      sse(
        event('response.failed', {
          response: {
            id: 'resp_synthetic_failed',
            status: 'failed',
            error: { code: 'server_error', message: 'Something went wrong.' },
            output: [],
          },
        }),
      ),
    );

    const error = await model
      .streamReply(REQUEST, quiet)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AnswerReplyError);
    expect(error).toMatchObject({
      retriable: true,
      failure: 'Azure OpenAI failed the reply: server_error',
    });
  });

  // Fails if someone reads a reply cut off by its budget as one that ended
  // by itself, or parses the call it cut off (the answer would fail before
  // its text and usage are saved).
  it('says the budget ran out when the reply is incomplete for it', async () => {
    const { model } = await azureAnswering(
      sse(
        event('response.incomplete', {
          response: {
            id: 'resp_synthetic_incomplete',
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [
              {
                id: 'msg_synthetic',
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: 'Your tags are' }],
              },
              // Synthetic: the budget ran out inside the call's arguments.
              {
                id: 'fc_synthetic',
                type: 'function_call',
                call_id: 'call_synthetic_cut',
                name: 'run_operation',
                arguments: '{"name":"tags_li',
              },
            ],
            usage: { input_tokens: 900, output_tokens: 2_000 },
          },
        }),
      ),
    );

    const reply = await model.streamReply(REQUEST, quiet);

    expect(reply).toMatchObject({
      stopped: false,
      content: [{ type: 'text', text: 'Your tags are' }],
      stopReason: 'max_tokens',
    });
  });

  // Fails if someone keeps reading after the reply's last event: a
  // connection reset before it closes would throw the finished reply away.
  it('keeps the finished reply when the connection resets after it', async () => {
    const { model } = await azureAnswering((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(STREAM);
      setTimeout(() => response.destroy(), 20);
    });

    const reply = await model.streamReply(REQUEST, quiet);

    expect(reply).toMatchObject({
      stopped: false,
      stopReason: 'tool_use',
    });
  });

  // Fails if someone stops carrying the end of one read over to the next:
  // an event split between two reads, as every real stream has, would fail
  // the reply. The CRLF case fails if CRLF is normalised per read.
  it.each([
    ['split between reads', STREAM, 37],
    [
      'with CRLF line ends split between reads',
      STREAM.replaceAll('\n', '\r\n'),
      3,
    ],
  ])('reads a stream %s', async (_case, body, size) => {
    const { model } = await azureAnswering(sliced(body, size));

    const reply = await model.streamReply(REQUEST, quiet);

    expect(reply).toMatchObject({
      stopped: false,
      stopReason: 'tool_use',
      content: [
        { type: 'reasoning' },
        { type: 'text', text: 'Let me look up your tags.' },
        { type: 'tool_use', id: 'call_synthetic_list_tags' },
      ],
    });
  });

  // Fails if someone lets an event of the wrong shape out as a bare parse
  // error: the job would retry the step and stream the answer again.
  it('fails the reply, for good, on an event of a shape it does not know', async () => {
    const { model } = await azureAnswering(
      sse(event('response.output_text.delta', { delta: 'no item id' })),
    );

    const error = await model
      .streamReply(REQUEST, quiet)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AnswerReplyError);
    expect(error).toMatchObject({
      retriable: false,
      failure: 'Azure OpenAI streamed an event that is not one of its own',
    });
  });

  // Fails if someone reads a failed answer's body outside the translation:
  // a connection cut mid-body would surface as a bare network error, with
  // no provider, no request id and no retry.
  it('asks again when the connection drops while an error is read', async () => {
    const { model, received } = await azureAnswering((response) => {
      // Synthetic: a 500 whose headers arrive, then its body is cut off.
      response.writeHead(500, {
        'content-type': 'application/json',
        'content-length': '200',
      });
      response.flushHeaders();
      response.write('{"error":');
      setTimeout(() => response.destroy(), 20);
    }, sse(STREAM));

    const reply = await model.streamReply(REQUEST, quiet);

    expect(received).toHaveLength(2);
    expect(reply.stopped).toBe(false);
  });

  // Fails if someone keeps the call open after reading stops: Azure would
  // go on writing, and billing, a reply nobody reads until the timeout.
  it('ends the call when the reply cannot be passed on', async () => {
    let closed: () => void = () => undefined;
    const connectionClosed = new Promise<void>((resolve) => (closed = resolve));
    const { model } = await azureAnswering((response) => {
      response.on('close', () => closed());
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(
        event('response.output_text.delta', {
          item_id: 'msg_synthetic',
          delta: 'Your tags',
        }),
      );
    });

    const error = await model
      .streamReply(REQUEST, {
        onText: () => Promise.reject(new Error('the database is down')),
        signal: new AbortController().signal,
      })
      .catch((caught: unknown) => caught);

    expect((error as Error).message).toBe('the database is down');
    await expect(connectionClosed).resolves.toBeUndefined();
  });

  // Fails if someone keeps a summary the provider cut short: it would stand
  // for the whole conversation with its end missing.
  it('refuses a summary cut short by its budget', async () => {
    const cut = JSON.parse(SUMMARY) as Record<string, unknown>;
    const { model } = await azureAnswering(
      json(
        200,
        JSON.stringify({
          ...cut,
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
        }),
      ),
    );

    const error = await model
      .compact(REQUEST)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConversationCompactionError);
    expect(error).toMatchObject({
      retriable: false,
      failure: 'Azure OpenAI cut the summary short (max_output_tokens)',
    });
  });

  // Fails if someone stores Azure's summary as a compaction block (Anthropic
  // would refuse it unsigned), lets the summary call reach for a tool, or
  // asks for no summary at all.
  it('compacts a conversation into a summary block written by this model', async () => {
    const { model, received } = await azureAnswering(json(200, SUMMARY));

    const block = await model.compact(REQUEST);

    expect(block).toEqual({
      type: 'summary',
      text: 'Priya asked which tags the workspace has; there are 5, the largest being stage_installation with 12 prompts. Nothing is open.',
      provider: 'azure',
      model: 'gpt-6.1-terra',
    });
    expect(received[0]?.body).toMatchObject({
      stream: false,
      tool_choice: 'none',
      input: [
        { role: 'user', content: 'Which tags do we have?' },
        { role: 'user', content: SUMMARY_REQUEST },
      ],
    });
  });
});
