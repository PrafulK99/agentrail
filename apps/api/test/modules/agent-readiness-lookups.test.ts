import type { BlobStore } from '@agentrail/blob-storage';
import { expect, it } from 'vitest';

import { brandQuery } from '../../src/adapters/readiness-lookups/parallel-search.js';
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
