import { expect, it } from 'vitest';
import type { Observation } from '@agentrail/readiness-contracts';
import { sitemapObservationUrls } from '../../src/checks/foundations/sitemap.js';
import { scoreScan } from '../../src/index.js';
import { noLookups } from '../support/lookups.js';
import { readFixture } from '../support/read-fixture.js';
import { siteFacts } from '../support/site-facts.js';

/** Chrome's render of `url`: a page view, which never holds a body. */
const rendered = (url: string): Observation => ({
  id: `browser:${url}`,
  attemptId: 'attempt',
  resourceId: `browser:${url}`,
  surfaceIds: ['website'],
  requestedUrl: url,
  finalUrl: url,
  capturedAt: '2026-12-14T00:00:00.000Z',
  kind: 'browser',
  request: { method: 'GET', headers: [], bodySha256: null },
  response: { status: 200, headers: [], text: null },
  state: 'complete',
  reasonCode: null,
  payload: { schemaVersion: 1 },
});

/**
 * A site that links to its own sitemap, robots.txt and llms.txt from its
 * pages: the crawl follows those links and Chrome renders each address, so
 * the scan holds a plain read of the file (with its body) and a render of
 * the same address (with none). The render comes first here, as it can in a
 * real scan.
 *
 * Fails if someone looks a file up among every read again, render included:
 * the sitemap walk picks the render and the engine throws "the evidence holds
 * none", so the whole scan fails to score.
 */
it('reads the files agents read from the plain read, never a Chrome render of the same address', () => {
  const fixture = readFixture('foundations/complete');
  const origin = 'https://example.com';
  const bundle = {
    ...fixture,
    observations: [
      rendered(`${origin}/sitemap.xml`),
      rendered(`${origin}/robots.txt`),
      rendered(`${origin}/llms.txt`),
      ...fixture.observations,
    ],
  };

  expect(sitemapObservationUrls(bundle)).toContain(`${origin}/sitemap.xml`);
  const result = scoreScan({
    bundle,
    siteFacts: siteFacts(),
    checkAnswers: null,
    lookups: noLookups(),
  });
  expect(result.checks.length).toBeGreaterThan(0);
});
