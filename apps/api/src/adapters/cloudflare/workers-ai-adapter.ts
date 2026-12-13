import { ZodError } from 'zod';

import { ClefProviderError, type ClefDecider } from '../../ports/clef.js';
import {
  PersonaProviderError,
  type PersonaChat,
} from '../../ports/simulation-persona.js';
import { retryAfterMs, waitOutRateLimits } from '../rate-limit-wait.js';
import {
  chatCompletionSchema,
  clefDecisionSchema,
  errorEnvelopeSchema,
} from './workers-ai-dtos.js';

/**
 * Clef for readiness's site facts, and the persona's chat model, through Cloudflare Workers AI's own REST
 * API, with `fetch`, as the Parallel adapter calls its provider. Clef is never
 * retried here: the job that asks it retries. The persona's call waits out a
 * rate limit and is asked again (`sendWaitingOutRateLimits`); nothing else
 * it meets is asked again.
 */

export interface WorkersAiAdapterConfig {
  readonly accountId: string;
  readonly apiToken: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to replay a captured response; unset in every real use. */
  readonly baseUrl?: string;
}

const API = 'https://api.cloudflare.com/client/v4/';

/** The persona's errors stay the persona's own: the same fields, the cause kept. */
function asPersonaError(error: ClefProviderError): PersonaProviderError {
  return new PersonaProviderError(
    error.retriable,
    error.failure,
    error.providerRef,
    {
      cause: error.cause,
      ...(error.status === null ? {} : { status: error.status }),
      ...(error.code === null ? {} : { code: error.code }),
    },
  );
}

/**
 * A run's default persona, through Workers AI's OpenAI-compatible chat
 * endpoint: one system text, one user message, one reply.
 */
export function createWorkersAiPersonaChat(
  config: WorkersAiAdapterConfig,
): PersonaChat {
  return {
    async reply({ model, system, user, signal, answerBy, onRefusal }) {
      let parsed;
      try {
        parsed = parse(
          chatCompletionSchema,
          await sendWaitingOutRateLimits(
            config,
            answerBy,
            (refusal) => onRefusal(asPersonaError(refusal)),
            `accounts/${config.accountId}/ai/v1/chat/completions`,
            {
              // No output cap: Gemma thinks before it answers and its thinking
              // counts against one. Measured: one question took 1,013-1,380
              // tokens, and a 2,000 cap cut a real reply off empty.
              model,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
            },
            signal,
          ),
        );
      } catch (error) {
        if (error instanceof ClefProviderError) throw asPersonaError(error);
        throw error;
      }
      return {
        text: parsed.choices[0].message.content,
        inputTokens: parsed.usage.prompt_tokens,
        outputTokens: parsed.usage.completion_tokens,
      };
    },
  };
}

/**
 * Readiness's site facts: one closed question, answered from `state` alone.
 * Workers AI answers a single question, as the site-facts lab measured
 * (528 calls, none refused).
 */
export function createWorkersAiDecider(
  config: WorkersAiAdapterConfig,
): ClefDecider {
  return {
    async decide(model, form) {
      const { answer } = parse(
        clefDecisionSchema,
        await send(config, clefPath(config, model), {
          state: form.state,
          questions: { answer: form.question },
        }),
      ).result.answers;
      return {
        model,
        // A probability of 0.5 or more is yes, as measured.
        answer:
          answer.type === 'noul'
            ? answer.noul >= 0.5
              ? 'yes'
              : 'no'
            : answer.choice,
      };
    },
  };
}

function parse<T>(
  schema: { parse(value: unknown): T },
  { body, ray }: Sent,
): T {
  try {
    return schema.parse(body);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    throw new ClefProviderError(
      false,
      "Workers AI's answer did not have the expected shape",
      ray,
      { cause: error },
    );
  }
}

/** The parsed answer, with Cloudflare's request id for support. */
interface Sent {
  readonly body: unknown;
  readonly ray: string | null;
}

/** Where a Clef model is run. */
function clefPath(config: WorkersAiAdapterConfig, model: string): string {
  return `accounts/${config.accountId}/ai/run/@cf/cloudflare/${model}`;
}

/**
 * Why a request ended without an answer, told apart because each points
 * somewhere else: the caller ended it (for the persona, the route's own
 * deadline, which names itself as the abort's reason, or the gateway or the
 * load balancer closing the connection, which names nothing), Workers AI ran
 * past our timeout, or the network failed. All of them read the same before,
 * so a persona timeout could not say whose it was.
 */
function unfinished(
  error: unknown,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): string {
  if (signal?.aborted === true) {
    const reason: unknown = signal.reason;
    return reason instanceof Error && reason.name !== 'AbortError'
      ? `the request to Workers AI was cancelled: ${reason.message}`
      : 'the request to Workers AI was cancelled: the caller stopped waiting';
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return `Workers AI did not answer within ${String(timeoutMs / 1000)} s`;
  }
  return 'the request to Workers AI did not complete';
}

async function send(
  config: WorkersAiAdapterConfig,
  path: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<Sent> {
  return answerOf(await ask(config, path, payload, signal));
}

/**
 * The persona's call, with Workers AI's rate limits waited out
 * (`waitOutRateLimits`): a 429 -- a rate limit, or 3040 "Capacity
 * temporarily exceeded" -- waited for by Workers AI's
 * `retry-after` when it sends one. The client's deadline is the persona
 * route's, `answerBy`. Nothing else is asked again: not a network error, not
 * a 5xx, not an answer of the wrong shape, not 3036's quota.
 */
async function sendWaitingOutRateLimits(
  config: WorkersAiAdapterConfig,
  answerBy: number,
  onRefusal: (refusal: ClefProviderError) => void,
  path: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<Sent> {
  return waitOutRateLimits(
    async () => {
      const asked = await ask(config, path, payload, signal);
      if (asked.response.status !== 429 || dailyAllocationUsed(asked))
        return { kind: 'answered', answer: answerOf(asked) };
      return {
        kind: 'rate_limited',
        refusal: refusalIn(asked),
        retryAfterMs: retryAfterMs(asked.response.headers, Date.now()),
      };
    },
    { answerBy, onRefusal, ...(signal === undefined ? {} : { signal }) },
  );
}

/**
 * Workers AI's 3036, "Account limited: You have used up your daily free
 * allocation" (its errors page, 6 Nov 2026): a quota no wait inside a run
 * clears, so it is the answer at once, as the gateway forwards a per-day
 * quota (`provider-refusal.ts`, Gemini's `PerDay`).
 */
function dailyAllocationUsed({ text }: Asked): boolean {
  const parsed = readJson(text);
  const envelope = errorEnvelopeSchema.safeParse(
    parsed.json ? parsed.body : undefined,
  );
  return (
    envelope.success && envelope.data.errors.some(({ code }) => code === 3036)
  );
}

/** Workers AI's answer, read whole; nothing about it is judged yet. */
interface Asked {
  readonly response: Response;
  readonly text: string;
}

/**
 * Only the request is guarded: every way it can fail -- DNS, reset, TLS, the
 * timeout -- says nothing about the question and is worth asking again.
 */
async function ask(
  config: WorkersAiAdapterConfig,
  path: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<Asked> {
  try {
    const response = await fetch(new URL(path, config.baseUrl ?? API), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal:
        signal === undefined
          ? AbortSignal.timeout(config.requestTimeoutMs)
          : AbortSignal.any([
              AbortSignal.timeout(config.requestTimeoutMs),
              signal,
            ]),
    });
    return { response, text: await response.text() };
  } catch (error) {
    throw new ClefProviderError(
      true,
      unfinished(error, signal, config.requestTimeoutMs),
      null,
      { cause: error },
    );
  }
}

/** The parsed answer, or the error its status or body says. */
function answerOf(asked: Asked): Sent {
  const { response, text } = asked;
  if (!response.ok) throw refusalIn(asked);
  const parsed = readJson(text);
  if (!parsed.json)
    throw new ClefProviderError(
      false,
      'Workers AI answered with something other than JSON',
      response.headers.get('cf-ray'),
      { cause: parsed.error },
    );
  return { body: parsed.body, ray: response.headers.get('cf-ray') };
}

/** The error a failing status says. */
function refusalIn({ response, text }: Asked): ClefProviderError {
  // 429 and 5xx are the provider busy or broken, worth asking again; any
  // other status describes this request, which would fail the same way.
  const retriable = response.status === 429 || response.status >= 500;
  const parsed = readJson(text);
  const codes = errorCodesOf(parsed);
  return new ClefProviderError(
    retriable,
    refusalOf(response.status, parsed),
    response.headers.get('cf-ray'),
    { status: response.status, ...(codes === null ? {} : { code: codes }) },
  );
}

/** Cloudflare's error codes alone ("3040"), when its envelope names any. */
function errorCodesOf(parsed: ParsedText): string | null {
  const envelope = errorEnvelopeSchema.safeParse(
    parsed.json ? parsed.body : undefined,
  );
  return envelope.success
    ? envelope.data.errors.map(({ code }) => String(code)).join(', ')
    : null;
}

/**
 * What Workers AI said with a failing status: each error's code and
 * Cloudflare's sentence ("Workers AI answered 401 10000: Authentication
 * error"), or the status alone when the body is not Cloudflare's envelope.
 */
function refusalOf(status: number, parsed: ParsedText): string {
  const envelope = errorEnvelopeSchema.safeParse(
    parsed.json ? parsed.body : undefined,
  );
  if (!envelope.success) return `Workers AI answered HTTP ${String(status)}`;
  const said = envelope.data.errors
    .map(({ code, message }) => `${String(code)}: ${message}`)
    .join('; ');
  return `Workers AI answered ${String(status)} ${said}`;
}

type ParsedText =
  | { readonly json: true; readonly body: unknown }
  | { readonly json: false; readonly error: SyntaxError };

function readJson(text: string): ParsedText {
  try {
    return { json: true, body: JSON.parse(text) as unknown };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { json: false, error };
  }
}
