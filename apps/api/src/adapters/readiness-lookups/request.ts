import { ZodError } from 'zod';

import { LookupProviderError } from '../../ports/readiness-lookups.js';

/**
 * One request to an outside source, with `fetch`, as the other provider
 * adapters call theirs. Never retried here: the scoring job retries one
 * source at a time.
 */

/**
 * How the scan names itself to the sources it asks. Wikimedia requires a
 * client to identify itself and say where to reach its operator.
 */
export const LOOKUP_USER_AGENT = 'Agentrail-Readiness/1 (https://agentrail.co)';

/** The headers sources name a request by, in the order they are looked for. */
const REQUEST_ID_HEADERS = ['x-request-id', 'x-vercel-id', 'cf-ray'];

export interface LookupRequest {
  readonly provider: string;
  readonly url: URL;
  readonly requestTimeoutMs: number;
  readonly method?: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** A status the source answers with that is itself an answer (PyPI's 404). */
  readonly answers?: readonly number[];
  /**
   * What the source said in a failing answer's body, in its own words, or
   * null when the body is not its error shape. Read only for a source whose
   * error sentence holds nothing from the request (Parallel's).
   */
  readonly refusal?: (body: unknown) => string | null;
}

export interface LookupResponse {
  readonly status: number;
  readonly body: unknown;
  readonly providerRef: string | null;
}

/** A source's answer as text, before it is read as JSON or a page. */
export interface LookupTextResponse {
  readonly status: number;
  readonly text: string;
  readonly providerRef: string | null;
}

/**
 * Only the request is guarded: every way it can fail -- DNS, reset, TLS, the
 * timeout -- says nothing about the company and is worth asking again.
 */
export async function lookupText(
  request: LookupRequest,
): Promise<LookupTextResponse> {
  let response: Response | undefined;
  let text: string;
  try {
    response = await fetch(request.url, {
      method: request.method ?? 'GET',
      headers: { 'user-agent': LOOKUP_USER_AGENT, ...request.headers },
      ...(request.body === undefined ? {} : { body: request.body }),
      signal: AbortSignal.timeout(request.requestTimeoutMs),
    });
    text = await response.text();
  } catch (error) {
    // Headers that arrived before the body failed still name the request.
    throw new LookupProviderError(
      request.provider,
      true,
      `the request to ${request.provider} did not complete`,
      response ? requestIdOf(response) : null,
      { cause: error },
    );
  }
  const providerRef = requestIdOf(response);
  if (!response.ok && !request.answers?.includes(response.status)) {
    // 408, 429 and 5xx are the source busy or broken, worth asking again; any
    // other status describes this request, which would fail the same way.
    const retriable =
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500 ||
      (response.status === 403 &&
        response.headers.get('x-ratelimit-remaining') === '0');
    const parsed = readJson(text);
    const said = parsed.json ? request.refusal?.(parsed.body) : undefined;
    throw new LookupProviderError(
      request.provider,
      retriable,
      typeof said === 'string'
        ? `${request.provider} answered ${String(response.status)} ${said}`
        : `${request.provider} answered HTTP ${String(response.status)}`,
      providerRef,
      { status: response.status },
    );
  }
  return { status: response.status, text, providerRef };
}

export async function lookupJson(
  request: LookupRequest,
): Promise<LookupResponse> {
  return jsonOf(request.provider, await lookupText(request));
}

/** A text answer read as JSON; anything else is unusable. */
export function jsonOf(
  provider: string,
  { status, text, providerRef }: LookupTextResponse,
): LookupResponse {
  // The parse error quotes the start of the provider's text, which never
  // reaches a log: it is dropped, as the Parallel adapter drops it.
  const parsed = readJson(text);
  if (!parsed.json)
    throw new LookupProviderError(
      provider,
      false,
      `${provider} answered with something other than JSON`,
      providerRef,
      { status },
    );
  return { status, body: parsed.body, providerRef };
}

type ParsedText =
  { readonly json: true; readonly body: unknown } | { readonly json: false };

function readJson(text: string): ParsedText {
  try {
    return { json: true, body: JSON.parse(text) as unknown };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { json: false };
  }
}

/** The answer read through its schema; a different shape is unusable. */
export function readAnswer<T>(
  provider: string,
  schema: { parse(value: unknown): T },
  response: LookupResponse,
): T {
  try {
    return schema.parse(response.body);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    throw new LookupProviderError(
      provider,
      false,
      `${provider}'s answer did not have the expected shape`,
      response.providerRef,
      { cause: error, status: response.status },
    );
  }
}

/** The provider's request id, from the first header that carries one. */
function requestIdOf(response: Response): string | null {
  return (
    REQUEST_ID_HEADERS.map((name) => response.headers.get(name)).find(
      (value) => value !== null,
    ) ?? null
  );
}
