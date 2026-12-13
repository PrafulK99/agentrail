import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { Candidate } from '../../../src/modules/brand-vaults/research/candidate.js';
import { stepsCandidates } from '../../../src/modules/brand-vaults/research/lists.js';
import { linkKeyVariables } from '../../../src/modules/brand-vaults/research/key-variables.js';

/**
 * Pagegrab's quickstart and its OpenAPI file's server and security scheme
 * (both synthetic). The quickstart sends `PAGEGRAB_API_KEY` to
 * `https://api.pagegrab.test/v1/web/scrape`; the OpenAPI file's API is
 * `https://api.pagegrab.test/v1`. A gate puts the test
 * key in the variable the vault links to that API (simulations'
 * `keySurfaceOf`); with no link, a run given a key cannot start.
 */
function fixture(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );
}

const quickstart = fixture('pagegrab-quickstart.txt');
const openapi = JSON.parse(fixture('pagegrab-openapi-trimmed.json')) as {
  servers: { url: string }[];
};
const company = { name: 'Pagegrab', domain: 'pagegrab.test' };
const pageUrl = 'https://docs.pagegrab.test/quickstart';
const source: Candidate['source'] = {
  kind: 'capture',
  captureId: 'pagegrab-quickstart',
  url: pageUrl,
  origin: 'model',
  excerpt: null,
};

/** The steps answer's key variable, as research turns it into a candidate. */
function keyVariableCandidates(answer: {
  values: { name: string; url: string; excerpt: string }[];
}): Candidate[] {
  return answer.values.flatMap(({ name, url, excerpt }) =>
    stepsCandidates({
      answer: {
        steps: [],
        key_variable: { name, api_url: url, source_url: pageUrl, excerpt },
        key_location: null,
        access_steps: [],
      },
      job: {
        key: 'scrape-a-page',
        name: 'scrape a page',
        importance: 4,
        productKey: 'scrape',
        pages: [pageUrl],
      },
      product: { key: 'scrape', name: 'Scrape', line: null, surfaces: [] },
      sources: [
        {
          url: pageUrl,
          finalUrl: pageUrl,
          label: 'docs page',
          text: quickstart,
          source,
        },
      ],
      company,
    }).map((found) => ({ ...found, source })),
  );
}

describe('a key variable from a docs page', () => {
  // The answer quotes the capture exactly, as extraction requires.
  const excerpt = '--header "Authorization: Bearer $PAGEGRAB_API_KEY"';
  const answer = {
    values: [
      {
        name: 'PAGEGRAB_API_KEY',
        url: 'https://api.pagegrab.test/v1/web/scrape',
        excerpt,
      },
    ],
  };
  const baseUrl: Candidate = {
    entity: { kind: 'api', key: 'api.pagegrab.test/v1' },
    attribute: 'base_url',
    value: { url: openapi.servers[0]?.url, environment: 'live' },
    link: null,
    source,
  };

  it('links to the API whose base URL its request starts with', () => {
    // Fails if someone drops the link step: the variable stays on an API
    // keyed by the request's address, which no product owns, and the gate
    // finds no key variable.
    const linked = linkKeyVariables([
      baseUrl,
      ...keyVariableCandidates(answer),
    ]);
    expect(
      linked.filter(({ attribute }) => attribute === 'key_variable'),
    ).toEqual([
      {
        entity: { kind: 'api', key: 'api.pagegrab.test/v1' },
        attribute: 'key_variable',
        value: { name: 'PAGEGRAB_API_KEY' },
        // Fails if someone links it to its own API again: PostgreSQL
        // refuses a fact that links its own entity, and a company's
        // research failed at publish on it (local chain, 2026-11-08).
        link: null,
        source,
      },
    ]);
  });

  it('does not link to an API on a base its request only shares a prefix with', () => {
    // Fails if someone matches by string prefix alone:
    // api.pagegrab.test/v1beta is not under api.pagegrab.test/v1.
    const linked = linkKeyVariables([
      baseUrl,
      ...keyVariableCandidates({
        values: [
          {
            name: 'PAGEGRAB_API_KEY',
            url: 'https://api.pagegrab.test/v1beta/web/scrape',
            excerpt,
          },
        ],
      }),
    ]);
    expect(
      linked.find(({ attribute }) => attribute === 'key_variable')?.entity,
    ).toEqual({ kind: 'api', key: 'api.pagegrab.test/v1beta/web/scrape' });
  });
});
