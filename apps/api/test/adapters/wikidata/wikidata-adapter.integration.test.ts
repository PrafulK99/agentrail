import { describe, expect, it } from 'vitest';

import { createWikidataAdapter } from '../../../src/adapters/wikidata/wikidata-adapter.js';
import { readDocument } from '../../../src/modules/brand-vaults/research/readers/index.js';
import type { ReaderParseError } from '../../../src/modules/brand-vaults/research/readers/parse.js';
import { readCapture, replay } from '../research-replay.js';

/**
 * Wikidata's action API, replayed from the captures in `fixtures/wikidata/`:
 * Mailer, whose site two items name as their official website (the company
 * and its Python library), and Greptile, whose site no item names.
 */

function parsed(error: ReaderParseError): never {
  throw error;
}

describe('wikidata adapter', () => {
  // Fails if someone treats a company with no Wikidata item as a failure:
  // most companies have none, so the adapter answers null without asking
  // for items, and the run goes on.
  it('answers null for a site no item names', async () => {
    const server = await replay({
      'GET /w/api.php': [readCapture('wikidata', 'search-greptile')],
    });
    const adapter = createWikidataAdapter({ baseUrl: server.baseUrl });

    await expect(adapter.companyItems('greptile.test', [])).resolves.toBeNull();
    expect(server.requests).toHaveLength(1);
  });

  // Fails if someone hands the reader every item the search found again:
  // Mailer's Python library is also named `mailer` and also gives
  // https://mailer.test as its official website, so its label was accepted
  // as a second company name in the live first fill.
  it.each([
    {
      case: 'the item its homepage JSON-LD names, without a search',
      named: ['Q123921042'],
      exchanges: ['entities-mailer-company'],
    },
    {
      case: 'only the company item of those the search found',
      named: [],
      exchanges: [
        'search-mailer',
        'entities-mailer',
        'entities-mailer-company',
      ],
    },
  ])("reads the company's name from $case", async ({ named, exchanges }) => {
    const server = await replay({
      'GET /w/api.php': exchanges.map((name) => readCapture('wikidata', name)),
    });
    const adapter = createWikidataAdapter({ baseUrl: server.baseUrl });

    const found = await adapter.companyItems('mailer.test', named);

    if (found === null)
      throw new Error('Wikidata found no item for mailer.test');
    const findings = readDocument(
      {
        url: found.url,
        finalUrl: found.url,
        kind: 'wikidata',
        text: found.text,
        source: 'private',
      },
      { name: 'Mailer', domain: 'mailer.test' },
      parsed,
    ).flatMap(({ output }) => output.findings);
    expect(findings).toEqual([
      {
        entity: { kind: 'company', key: 'mailer.test' },
        attribute: 'name',
        value: { text: 'Mailer' },
        link: null,
      },
    ]);
    expect(server.requests).toHaveLength(exchanges.length);
  });
});
