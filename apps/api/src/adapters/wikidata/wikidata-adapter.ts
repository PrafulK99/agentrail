import { z } from 'zod';

import {
  WikidataError,
  type WikidataEntities,
  type WikidataEntityLookup,
} from '../../ports/wikidata-entities.js';

/**
 * Wikidata's public action API (https://www.wikidata.org/w/api.php), no key.
 * The items the company's JSON-LD names are asked for directly with
 * `wbgetentities`. Without them, a search for the items whose official
 * website (P856) is the domain's site (`list=search` with `haswbstatement`,
 * which matches a statement's exact value, so each way a site is written is
 * asked), then those items, then, when some of them aren't companies, the
 * company items alone. No item is an answer: nothing more is asked. Never
 * retried here: retries belong to the job that asks.
 */
const BASE_URL = 'https://www.wikidata.org/';
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Wikimedia's User-Agent policy asks every client to name itself and where
 * its operator is reached.
 */
const USER_AGENT = 'Agentrail-BrandVault (https://agentrail.co)';

/** Wikidata's "official website" property. */
const OFFICIAL_WEBSITE = 'P856';

/** Wikidata's "instance of" property, and its item for a company. */
const INSTANCE_OF = 'P31';
const COMPANY = 'Q783794';

/** Only what this adapter uses is enforced: each hit's item id. */
const searchSchema = z.object({
  query: z.object({
    search: z.array(z.object({ title: z.string().min(1) })),
  }),
});

/**
 * The items' JSON is the reader's to read; here only that it is the items,
 * and each one's instance-of values, which say whether it is a company.
 */
const entitiesSchema = z.object({
  entities: z.record(
    z.string(),
    z.object({
      claims: z
        .record(
          z.string(),
          z.array(
            z.object({
              mainsnak: z.object({
                datavalue: z.object({ value: z.unknown() }).optional(),
              }),
            }),
          ),
        )
        .optional(),
    }),
  ),
});

type Entities = z.infer<typeof entitiesSchema>['entities'];

/** Whether an item's instance-of names a company. */
function isCompany(item: Entities[string]): boolean {
  return (item.claims?.[INSTANCE_OF] ?? []).some(({ mainsnak }) => {
    const value = mainsnak.datavalue?.value;
    return (
      typeof value === 'object' &&
      value !== null &&
      'id' in value &&
      value.id === COMPANY
    );
  });
}

/** The action API answers a refused request `200` with this object. */
const apiErrorSchema = z.object({
  error: z.object({ code: z.string().min(1), info: z.string() }),
});

/**
 * `408`, `429` and `5xx` are the service busy or broken, worth asking again;
 * any other status describes this request, which would fail the same way.
 */
function retriableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** The ways a site's address is written as an official website. */
function siteAddresses(domain: string): string[] {
  return ['https', 'http'].flatMap((scheme) =>
    [domain, `www.${domain}`].flatMap((host) => [
      `${scheme}://${host}`,
      `${scheme}://${host}/`,
    ]),
  );
}

export interface WikidataAdapterConfig {
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly baseUrl?: string;
}

export function createWikidataAdapter(
  config: WikidataAdapterConfig = {},
): WikidataEntityLookup {
  async function ask(
    params: Record<string, string>,
  ): Promise<{ url: string; text: string; body: unknown }> {
    const url = new URL('w/api.php', config.baseUrl ?? BASE_URL);
    url.search = new URLSearchParams({ format: 'json', ...params }).toString();

    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      // DNS, reset, TLS or the timeout: nothing was learnt about the company.
      throw new WikidataError(
        true,
        'the request to Wikidata did not complete',
        { cause: error },
      );
    }
    if (!response.ok)
      throw new WikidataError(
        retriableStatus(response.status),
        `Wikidata answered HTTP ${String(response.status)}`,
      );
    const body = readJson(text);
    const refused = apiErrorSchema.safeParse(body);
    if (refused.success)
      throw new WikidataError(
        false,
        `Wikidata answered ${refused.data.error.code}: ${refused.data.error.info}`,
      );
    return { url: url.toString(), text, body };
  }

  /** The items `ids`, with their labels and claims, in English. */
  async function items(ids: readonly string[]) {
    const answer = await ask({
      action: 'wbgetentities',
      ids: ids.join('|'),
      props: 'labels|claims',
      languages: 'en',
    });
    const entities = entitiesSchema.safeParse(answer.body);
    if (!entities.success)
      throw new WikidataError(
        false,
        "Wikidata's items answer did not have the expected shape",
        { cause: entities.error },
      );
    return {
      url: answer.url,
      text: answer.text,
      entities: entities.data.entities,
    };
  }

  return {
    companyItems: async (domain, named): Promise<WikidataEntities | null> => {
      if (named.length > 0) {
        const own = await items(named);
        return { url: own.url, text: own.text };
      }
      const search = await ask({
        action: 'query',
        list: 'search',
        srnamespace: '0',
        srsearch: `haswbstatement:${siteAddresses(domain)
          .map((address) => `${OFFICIAL_WEBSITE}=${address}`)
          .join('|')}`,
      });
      const hits = searchSchema.safeParse(search.body);
      if (!hits.success)
        throw new WikidataError(
          false,
          "Wikidata's search answer did not have the expected shape",
          { cause: hits.error },
        );
      const ids = hits.data.query.search.map(({ title }) => title);
      if (ids.length === 0) return null;

      const found = await items(ids);
      const companies = ids.filter((id) => {
        const item = found.entities[id];
        return item !== undefined && isCompany(item);
      });
      if (companies.length === 0) return null;
      if (companies.length === ids.length)
        return { url: found.url, text: found.text };
      // The stored document is Wikidata's own answer for the company's
      // items only, so the reader never sees another item.
      const own = await items(companies);
      return { url: own.url, text: own.text };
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
