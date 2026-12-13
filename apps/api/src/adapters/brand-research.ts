import { ZodError } from 'zod';

import type { ResearchProviderName } from '../ports/brand-research.js';
import {
  BrandResearchError,
  type ResearchFailureCode,
} from '../ports/provider-failure.js';

/**
 * What the outside research adapters share:
 * one request with `fetch`, the provider's label, and reading an answer
 * against its contract. Each adapter keeps its own endpoints, request,
 * error sentences and answer shape.
 */

/** The provider's display name, as its messages say it. */
const PROVIDER_LABELS: Readonly<Record<ResearchProviderName, string>> = {
  parallel: 'Parallel',
  exa: 'Exa',
  context_dev: 'context.dev',
  firecrawl: 'Firecrawl',
};

export function providerLabel(provider: ResearchProviderName): string {
  return PROVIDER_LABELS[provider];
}

/**
 * A response that does not match the contract makes the answer unusable.
 * Anything else thrown while reading it is a defect here and is left alone.
 */
export function readContract<T>(
  provider: ResearchProviderName,
  providerRef: string | null,
  read: () => T,
): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    throw new BrandResearchError(
      provider,
      'research_unusable',
      `${providerLabel(provider)}'s answer did not match the research contract`,
      providerRef,
      { cause: error },
    );
  }
}

export interface ResearchRequest {
  readonly provider: ResearchProviderName;
  readonly url: URL;
  readonly timeoutMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly method?: 'GET' | 'POST';
  readonly body?: unknown;
  /**
   * The provider's own sentence in a failing answer's body, or null when the
   * body is not its error shape.
   */
  readonly sentence: (body: unknown) => string | null;
  /** The provider's reference in a body, where it puts one there. */
  readonly bodyRef?: (body: unknown) => string | null;
}

export interface ResearchResponse {
  readonly body: unknown;
  readonly providerRef: string | null;
}

/**
 * A status the provider owns. `408`, `429` and `5xx` are the provider busy or
 * broken, worth asking again. `401`, `402` and `403` are a key the provider
 * refuses or an account it will not serve: fixed by changing configuration,
 * never by asking again. Everything else describes this request, which would
 * fail the same way.
 */
function codeForStatus(status: number): ResearchFailureCode {
  if (status === 401 || status === 402 || status === 403) {
    return 'provider_not_configured';
  }
  if (status === 408 || status === 429 || status >= 500) {
    return 'research_unavailable';
  }
  return 'research_unusable';
}

/**
 * One request, never retried here: a create has no idempotency key at any of
 * the four providers, so asking again could start and pay for a second run.
 * Only the request itself is guarded: every way it can fail -- DNS, reset,
 * TLS, the timeout -- says nothing about the research.
 */
export async function researchRequest(
  request: ResearchRequest,
): Promise<ResearchResponse> {
  const label = providerLabel(request.provider);
  let response: Response | undefined;
  let text: string;
  try {
    response = await fetch(request.url, {
      method: request.method ?? 'GET',
      headers: { ...request.headers, 'content-type': 'application/json' },
      ...(request.body === undefined
        ? {}
        : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(request.timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    throw new BrandResearchError(
      request.provider,
      'research_unavailable',
      `the request to ${label} did not complete`,
      response ? response.headers.get('x-request-id') : null,
      { cause: error },
    );
  }

  const parsed = readJson(text);
  const providerRef =
    (parsed.json ? request.bodyRef?.(parsed.body) : null) ??
    response.headers.get('x-request-id');

  if (!response.ok) {
    const sentence = parsed.json ? request.sentence(parsed.body) : null;
    throw new BrandResearchError(
      request.provider,
      codeForStatus(response.status),
      `${label} answered HTTP ${String(response.status)}${sentence === null ? '' : `: ${sentence}`}`,
      providerRef,
    );
  }
  // The parse error quotes the start of the provider's text, which never
  // reaches a log: it is dropped.
  if (!parsed.json) {
    throw new BrandResearchError(
      request.provider,
      'research_unusable',
      `${label}'s answer was not JSON`,
      providerRef,
    );
  }
  return { body: parsed.body, providerRef };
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
