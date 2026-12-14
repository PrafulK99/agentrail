import { createServer } from 'node:http';

import type { BlobStore } from '@agentrail/blob-storage';
import { expect, it } from 'vitest';

import { brandQuery } from '../../src/adapters/readiness-lookups/parallel-search.js';
import { createRegistryLookups } from '../../src/adapters/readiness-lookups/registries.js';
import { createReadinessLookupsService } from '../../src/modules/agent-readiness/lookups-service.js';
import { unaskedSources } from '../support/readiness.js';

/**
 * Who a scan looks up, from its website's host.
 *
 * Fails if someone reads the company's name without the platforms' private
 * suffixes, so every company on `vercel.app` is looked up as Vercel, or
 * takes the domain from the scanned host rather than its registrable domain,
 * so a scan of docs.stripe.com would not count results on stripe.com.
 */
it.each([
  ['www.mailer.test', { domain: 'mailer.test', brand: 'mailer' }],
  [
    'meta-models.github.io',
    { domain: 'meta-models.github.io', brand: 'meta-models' },
  ],
  ['docs.stripe.com', { domain: 'stripe.com', brand: 'stripe' }],
])('looks %s up as %o', (site, subject) => {
  const lookups = createReadinessLookupsService({
    productTerm: {
      model: 'anthropic:claude-haiku-5-5',
      writer: { notSet: 'ANTHROPIC_API_KEY' },
    },
    store: new Promise<BlobStore>(() => undefined),
    sources: unaskedSources(),
  });
  expect(lookups.subject(site)).toEqual({ subject });
});

/**
 * What the brand search asks: the name with the main product term Clef
 * picked, as the method searches, or the name alone without one.
 *
 * Fails if someone drops the product term from the query, searches the
 * name twice when the term starts with it, or searches something else when
 * there is none.
 */
it.each([
  ['mailer', 'email API', 'mailer email API'],
  ['drizzle', 'Drizzle ORM', 'drizzle ORM'],
  ['mailer', null, 'mailer'],
])('%s with %s searches "%s"', (brand, productTerm, query) => {
  expect(brandQuery({ domain: `${brand}.com`, brand, productTerm })).toBe(
    query,
  );
});

/**
 * A company whose name npm or skills.sh cannot search (`x.example`: both
 * refuse a one-character search with HTTP 400, and npm one over 64
 * characters) is recorded failed in our words,
 * with no request sent and no failure to report.
 *
 * Fails if someone drops the length rule, so the registry is asked, answers
 * 400, and every such scan reports a `LookupProviderError` to Sentry;
 * or if someone records it answered with no results, which would
 * fail the checks that read it instead of leaving them couldn't-check.
 */
it.each([
  ['npm', 'x', 'npm searches only names of 2 to 64 characters'],
  ['npm', 'a'.repeat(65), 'npm searches only names of 2 to 64 characters'],
  ['skills-sh', 'x', 'skills.sh searches only names of 2 characters or more'],
] as const)(
  'records %s failed, unasked, for the name %s',
  async (source, brand, cause) => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(400).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new TypeError('the replay server has no port');
    const baseUrl = `http://127.0.0.1:${String(address.port)}/`;
    const registries = createRegistryLookups({
      requestTimeoutMs: 5_000,
      baseUrls: { npm: baseUrl, skillsSh: baseUrl },
    });
    const lookups = createReadinessLookupsService({
      productTerm: {
        model: 'anthropic:claude-haiku-5-5',
        writer: { notSet: 'ANTHROPIC_API_KEY' },
      },
      store: new Promise<BlobStore>(() => undefined),
      sources: {
        ...unaskedSources(),
        npm: registries.npm,
        'skills-sh': registries['skills-sh'],
      },
    });
    try {
      const outcome = await lookups.look(
        source,
        { domain: `${brand}.example`, brand, productTerm: null },
        true,
      );
      expect(outcome).toEqual({
        answer: {
          status: 'failed',
          cause: expect.stringContaining(cause) as unknown,
        },
        error: null,
      });
      expect(requests).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
