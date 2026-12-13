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

/** Read non-strictly: the provider adds fields this adapter has no use for. */
const searchSchema = z.object({
  results: z.array(z.object({ url: z.string().min(1), title: z.string() })),
});

/**
 * The body Parallel answers a failure with: its code and its sentence
 * ("Invalid API key (C.1)"), which describes the key or the request's form,
 * never the query, so it is kept.
 */
const errorBodySchema = z.object({ code: z.number(), message: z.string() });

function refusal(body: unknown): string | null {
  const parsed = errorBodySchema.safeParse(body);
  return parsed.success
    ? `${String(parsed.data.code)}: ${parsed.data.message}`
    : null;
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
    results: results.map((r) => ({ url: r.url, title: r.title })),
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
