import { z } from 'zod';

import {
  BlockedPageError,
  type BlockedPageReader,
} from '../../ports/blocked-pages.js';

/**
 * context.dev's Scrape: `POST /v1/web/scrape` with `formats.markdown`
 * (https://docs.context.dev/quickstart, read 2026-11-08). A `200` can still
 * hold a failed output, so `markdown.success` is checked before `data` is
 * read. One page costs one credit (`key_metadata.credits_consumed`,
 * measured on Buildrunner's quickstart, 2026-11-08). Never retried here:
 * retries belong to the job that asks.
 */
const BASE_URL = 'https://api.context.dev/';
const REQUEST_TIMEOUT_MS = 60_000;

const scrapeSchema = z.object({
  url: z.string().min(1).optional(),
  request_id: z.string().min(1).optional(),
  markdown: z.object({
    success: z.boolean().nullable(),
    data: z.string().nullable(),
    error_code: z.string().optional(),
    message: z.string().optional(),
  }),
});

/** `{message, error_code, request_id}`, the spec's `ErrorResponse`. */
const errorSchema = z.object({
  message: z.string().min(1),
  error_code: z.string().min(1).optional(),
  request_id: z.string().min(1).optional(),
});

function retriableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export interface ContextDevScrapeConfig {
  readonly apiKey: string;
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly baseUrl?: string;
}

export function createContextDevScrapeAdapter(
  config: ContextDevScrapeConfig,
): BlockedPageReader {
  return {
    read: async (url) => {
      let response: Response;
      let text: string;
      try {
        response = await fetch(
          new URL('/v1/web/scrape', config.baseUrl ?? BASE_URL),
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ url, formats: { markdown: true } }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          },
        );
        text = await response.text();
      } catch (error) {
        // DNS, reset, TLS or the timeout: nothing was read.
        throw new BlockedPageError(
          true,
          'the request to context.dev did not complete',
          null,
          { cause: error },
        );
      }
      const body = readJson(text);
      if (!response.ok) {
        const parsed = errorSchema.safeParse(body);
        throw new BlockedPageError(
          retriableStatus(response.status),
          `context.dev answered HTTP ${String(response.status)}${
            parsed.success
              ? `: ${parsed.data.error_code ?? 'error'}: ${parsed.data.message}`
              : ''
          }`,
          (parsed.success ? parsed.data.request_id : undefined) ??
            response.headers.get('x-request-id'),
        );
      }
      const parsed = scrapeSchema.safeParse(body);
      if (!parsed.success)
        throw new BlockedPageError(
          false,
          "context.dev's answer did not match the scrape response",
          response.headers.get('x-request-id'),
          { cause: parsed.error },
        );
      const { markdown } = parsed.data;
      if (markdown.success !== true || markdown.data === null)
        throw new BlockedPageError(
          false,
          `context.dev could not read the page: ${markdown.error_code ?? 'no markdown'}${
            markdown.message === undefined ? '' : `: ${markdown.message}`
          }`,
          parsed.data.request_id ?? response.headers.get('x-request-id'),
        );
      return { finalUrl: parsed.data.url ?? url, markdown: markdown.data };
    },
  };
}

/** The body as JSON, or undefined when it is not: no schema then matches it. */
function readJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}
