import { z } from 'zod';

import type {
  PageCopyReader,
  WordingSearch,
} from '../../ports/brand-research.js';
import {
  readContract,
  researchRequest,
  type ResearchResponse,
} from '../brand-research.js';

/**
 * Exa's search and contents endpoints (`https://exa.ai/docs`): `/search`
 * for the wording question, `/contents` for its own copy of a page our
 * collector was refused.
 */
const BASE_URL = 'https://api.exa.ai/';
const REQUEST_TIMEOUT_MS = 30_000;
/** `/contents` takes up to 100 addresses a call (Exa's documented limit). */
const CONTENTS_PER_CALL = 100;

/**
 * A search answer, read non-strictly: only what is used is enforced. A
 * result with no highlights gives no wording.
 */
const searchSchema = z.object({
  results: z.array(
    z.object({
      url: z.string(),
      title: z.string().nullable().optional(),
      highlights: z.array(z.string()).nullable().optional(),
    }),
  ),
  costDollars: z.object({ total: z.number() }).nullable().optional(),
});

/**
 * A contents answer: the text of each page Exa could read, and a status per
 * address, `error` with a tag such as `CRAWL_HTTP_403` when it could not.
 */
const contentsSchema = z.object({
  results: z.array(
    z.object({ url: z.string(), text: z.string().nullable().optional() }),
  ),
  statuses: z
    .array(
      z.object({
        id: z.string(),
        status: z.string(),
        error: z
          .object({ tag: z.string().nullable().optional() })
          .nullable()
          .optional(),
      }),
    )
    .nullable()
    .optional(),
});

/**
 * Exa's sentence for a failed request. The spec documents
 * `{error: {type, code, message}}`; a refused key was seen to answer
 * `{requestId, error: "<sentence>", tag}` instead (captured 2026-11-03).
 * Neither repeats the key.
 */
const errorSchema = z.union([
  z.object({
    error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
  z.object({ error: z.string().min(1), tag: z.string().min(1).optional() }),
]);

function sentence(body: unknown): string | null {
  const parsed = errorSchema.safeParse(body);
  if (!parsed.success) return null;
  const { error } = parsed.data;
  if (typeof error !== 'string') return `${error.code}: ${error.message}`;
  return 'tag' in parsed.data && parsed.data.tag !== undefined
    ? `${parsed.data.tag}: ${error}`
    : error;
}

const requestIdSchema = z.object({ requestId: z.string().min(1) });

function bodyRef(body: unknown): string | null {
  const parsed = requestIdSchema.safeParse(body);
  return parsed.success ? parsed.data.requestId : null;
}

export interface ExaAdapterConfig {
  readonly apiKey: string;
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly baseUrl?: string;
}

function sender(config: ExaAdapterConfig) {
  return (path: string, payload: unknown): Promise<ResearchResponse> =>
    researchRequest({
      provider: 'exa',
      url: new URL(path, config.baseUrl ?? BASE_URL),
      timeoutMs: REQUEST_TIMEOUT_MS,
      headers: { 'x-api-key': config.apiKey },
      method: 'POST',
      body: payload,
      sentence,
      bodyRef,
    });
}

/**
 * One search per situation: the query describes the pages wanted, the
 * company's own domain is excluded by filter, and the highlights are taken
 * for the situation's sentence. `numResults` is not sent: Exa's default of
 * 10 is what its listed price includes.
 */
export function createExaWordingSearch(
  config: ExaAdapterConfig,
): WordingSearch {
  const send = sender(config);
  return {
    search: async (question) => {
      const { body, providerRef } = await send('/search', {
        query: question.query,
        type: 'auto',
        excludeDomains: [question.excludeDomain],
        contents: { highlights: { query: question.situation } },
      });
      const answer = readContract('exa', providerRef, () =>
        searchSchema.parse(body),
      );
      return {
        results: answer.results.map((result) => ({
          url: result.url,
          title: result.title ?? null,
          passages: result.highlights ?? [],
        })),
        costDollars: answer.costDollars?.total ?? null,
      };
    },
  };
}

/** Exa's own copy of each page, read by address, 100 a call. */
export function createExaPageCopy(config: ExaAdapterConfig): PageCopyReader {
  const send = sender(config);
  return {
    read: async (urls) => {
      const pages: (
        { url: string; text: string } | { url: string; failure: string }
      )[] = [];
      for (let at = 0; at < urls.length; at += CONTENTS_PER_CALL) {
        const batch = urls.slice(at, at + CONTENTS_PER_CALL);
        // In order: one call per hundred addresses.
        // eslint-disable-next-line no-await-in-loop
        const { body, providerRef } = await send('/contents', {
          urls: batch,
          text: true,
        });
        const answer = readContract('exa', providerRef, () =>
          contentsSchema.parse(body),
        );
        const texts = new Map(
          answer.results.flatMap(({ url, text }) =>
            text === undefined || text === null || text.trim() === ''
              ? []
              : [[url, text] as const],
          ),
        );
        const failures = new Map(
          (answer.statuses ?? []).flatMap((status) =>
            status.status === 'success'
              ? []
              : [[status.id, status.error?.tag ?? status.status] as const],
          ),
        );
        for (const url of batch) {
          const text = texts.get(url);
          pages.push(
            text === undefined
              ? { url, failure: failures.get(url) ?? 'no text returned' }
              : { url, text },
          );
        }
      }
      return pages;
    },
  };
}
