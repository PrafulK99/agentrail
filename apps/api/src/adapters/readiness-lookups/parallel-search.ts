import { z } from 'zod';

import type {
  LookupAnswer,
  LookupQuery,
  LookupSubject,
} from '../../ports/readiness-lookups.js';
import { lookupJson, readAnswer } from './request.js';

/**
 * Web search through Parallel's Search API: the company's name with its main
 * product term (or alone, without one); and the two searches an agent runs
 * by product name before building with it, one for its API docs and one for
 * its MCP server, SDK or CLI. Ten results each, the scoring model's "top 10".
 */

const API = 'https://api.parallel.ai/';
const RESULTS = 10;

export interface ParallelSearchConfig {
  readonly apiKey: string;
  readonly requestTimeoutMs: number;
  /** Overridden only to replay a captured response; unset in every real use. */
  readonly baseUrl?: string;
}

/**
 * Read non-strictly: the provider adds fields this adapter has no use for. A
 * result's title is `string | null` and may be left out ("Title of the
 * webpage, if available": Parallel's Search API reference, 13 Dec 2026).
 */
const searchSchema = z.object({
  results: z.array(
    z.object({
      url: z.string().min(1),
      title: z.string().nullable().optional(),
    }),
  ),
});

/**
 * The bodies Parallel answers a failure with, both kept as its sentence,
 * which describes the key, the account or the request's form, never the
 * query: the code and sentence it answered a refused key with when captured
 * ("16: Invalid API key (C.1)"), and the shape its errors reference
 * documents, `{ type: 'error', error: { ref_id, message, detail } }` --
 * `detail` is not kept, as nothing says it holds nothing from the request.
 */
const errorBodySchema = z.union([
  z.object({ code: z.number(), message: z.string() }),
  z.object({
    type: z.literal('error'),
    error: z.object({ ref_id: z.string(), message: z.string() }),
  }),
]);

function refusal(body: unknown): string | null {
  const parsed = errorBodySchema.safeParse(body);
  if (!parsed.success) return null;
  return 'code' in parsed.data
    ? `${String(parsed.data.code)}: ${parsed.data.message}`
    : `${parsed.data.error.message} (ref ${parsed.data.error.ref_id})`;
}

async function search(
  config: ParallelSearchConfig,
  asked: string,
  request: Record<string, unknown>,
): Promise<LookupAnswer<'brand-search'>> {
  const response = await lookupJson({
    provider: 'Parallel',
    url: new URL('v1beta/search', config.baseUrl ?? API),
    requestTimeoutMs: config.requestTimeoutMs,
    method: 'POST',
    headers: {
      'x-api-key': config.apiKey,
      'content-type': 'application/json',
      'parallel-beta': 'search-extract-2025-10-10',
    },
    body: JSON.stringify({ ...request, max_results: RESULTS }),
    refusal,
  });
  const { results } = readAnswer('Parallel', searchSchema, response);
  return {
    asked,
    // A result without a title is kept with an empty one, as the registries
    // keep a package without a description.
    results: results.map((r) => ({ url: r.url, title: r.title ?? '' })),
  };
}

/**
 * The brand search's query: the company's name and its main product term,
 * as the brand search asks ("Mailer Email API"), or the name alone. A term
 * that starts with the name anyway ("Drizzle ORM") loses it, so the name is
 * searched once.
 */
export function brandQuery(query: LookupQuery): string {
  if (query.productTerm === null) return query.brand;
  const words = query.productTerm.trim().split(/\s+/);
  const term =
    words[0]?.toLowerCase() === query.brand.toLowerCase()
      ? words.slice(1).join(' ')
      : words.join(' ');
  return term ? `${query.brand} ${term}` : query.brand;
}

/** The first developer search: the product's API docs. */
export function docsQuery(subject: LookupSubject): string {
  return `${subject.brand} API docs`;
}

/** The second developer search: the product's MCP server, SDK or CLI. */
export function toolsQuery(subject: LookupSubject): string {
  return `${subject.brand} MCP server, SDK or CLI`;
}

export function createParallelSearch(config: ParallelSearchConfig) {
  return {
    'brand-search': (query: LookupQuery) => {
      const asked = brandQuery(query);
      return search(config, asked, { search_queries: [asked] });
    },
    'developer-search': (subject: LookupSubject) => {
      const asked = docsQuery(subject);
      return search(config, asked, { search_queries: [asked] });
    },
    'tools-search': (subject: LookupSubject) => {
      const asked = toolsQuery(subject);
      return search(config, asked, { search_queries: [asked] });
    },
  };
}
