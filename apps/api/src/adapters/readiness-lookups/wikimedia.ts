import { z } from 'zod';

import type {
  LookupAnswer,
  LookupSubject,
} from '../../ports/readiness-lookups.js';
import { lookupJson, readAnswer } from './request.js';

/**
 * Wikipedia and Wikidata, through Wikimedia's public APIs; no key.
 *
 * Wikipedia: one search for the company's name, each article found with its
 * external links to the company's domain or a subdomain (`elquery`).
 * Wikidata: one query of its SPARQL service, the entities its search finds
 * for the name that state an official website (P856), in search order.
 */

const WIKIPEDIA_API = 'https://en.wikipedia.org/';
const WIKIDATA_QUERY = 'https://query.wikidata.org/';

export interface WikimediaConfig {
  readonly requestTimeoutMs: number;
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly wikipediaBaseUrl?: string;
  readonly wikidataBaseUrl?: string;
}

const wikipediaSchema = z.object({
  query: z
    .object({
      pages: z.array(
        z.object({
          title: z.string(),
          /** The article's place in the search's order, from 1. */
          index: z.number(),
          extlinks: z.array(z.object({ url: z.string().min(1) })).optional(),
        }),
      ),
    })
    .optional(),
});

const wikidataSchema = z.object({
  results: z.object({
    bindings: z.array(
      z.object({
        item: z.object({ value: z.string() }),
        itemLabel: z.object({ value: z.string() }),
        website: z.object({ value: z.string().min(1) }),
      }),
    ),
  }),
});

/** A SPARQL string literal of the name: only quotes and backslashes need escaping. */
function literal(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function createWikimediaLookups(config: WikimediaConfig) {
  return {
    wikipedia: async (
      subject: LookupSubject,
    ): Promise<LookupAnswer<'wikipedia'>> => {
      const url = new URL(
        'w/api.php',
        config.wikipediaBaseUrl ?? WIKIPEDIA_API,
      );
      url.search = new URLSearchParams({
        action: 'query',
        format: 'json',
        formatversion: '2',
        generator: 'search',
        gsrsearch: subject.brand,
        prop: 'extlinks|pageprops',
        ppprop: 'wikibase_item',
        elquery: `*.${subject.domain}`,
        ellimit: 'max',
      }).toString();
      const { query } = readAnswer(
        'Wikipedia',
        wikipediaSchema,
        await lookupJson({
          provider: 'Wikipedia',
          url,
          requestTimeoutMs: config.requestTimeoutMs,
        }),
      );
      return {
        search: subject.brand,
        pages: [...(query?.pages ?? [])]
          .sort((a, b) => a.index - b.index)
          .map((page) => ({
            title: page.title,
            links: (page.extlinks ?? []).map((link) => link.url),
          })),
      };
    },

    wikidata: async (
      subject: LookupSubject,
    ): Promise<LookupAnswer<'wikidata'>> => {
      const url = new URL('sparql', config.wikidataBaseUrl ?? WIKIDATA_QUERY);
      url.search = new URLSearchParams({
        query: `SELECT ?item ?itemLabel ?website ?ordinal WHERE { SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch"; mwapi:search ${literal(subject.brand)}; mwapi:language "en". ?item wikibase:apiOutputItem mwapi:item. ?ordinal wikibase:apiOrdinal true. } ?item wdt:P856 ?website. SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } ORDER BY ?ordinal`,
      }).toString();
      const { results } = readAnswer(
        'Wikidata',
        wikidataSchema,
        await lookupJson({
          provider: 'Wikidata',
          url,
          requestTimeoutMs: config.requestTimeoutMs,
          headers: { accept: 'application/sparql-results+json' },
        }),
      );
      return {
        search: subject.brand,
        items: results.bindings.map((b) => ({
          id: b.item.value.slice(b.item.value.lastIndexOf('/') + 1),
          label: b.itemLabel.value,
          website: b.website.value,
        })),
      };
    },
  };
}
