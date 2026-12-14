import { expect, it } from 'vitest';
import type { Observation } from '@agentrail/readiness-contracts';
import { pageFor } from '../../src/checks/foundations/http.js';
import { evaluateLlms } from '../../src/checks/foundations/llms.js';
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

/**
 * A site whose CDN refuses ChatGPT-User but serves a browser, and links its
 * llms.txt from its pages: the scan reads the file as an agent does (403)
 * and the crawl reads the same address as a page (200). Either can finish
 * first.
 *
 * Fails if someone judges the file on whichever read came first: the page
 * read gave the site credit for a file agents are refused, and the same site
 * scored differently from one scan to the next.
 */
it.each(['page read first', 'file read first'])(
  'judges llms.txt on the read made as an agent, with the %s',
  (order) => {
    const fixture = readFixture('foundations/complete');
    const llms = fixture.observations.find((o) =>
      o.requestedUrl.endsWith('/llms.txt'),
    );
    if (!llms) throw new Error('the fixture has no llms.txt read');
    const asAgent: Observation = {
      ...llms,
      id: 'llms-as-agent',
      request: {
        ...llms.request,
        headers: [{ name: 'accept', value: 'text/plain, text/markdown' }],
      },
      response: { status: 403, headers: [], text: 'Forbidden' },
      state: 'blocked',
      reasonCode: 'destination.access_blocked',
    };
    const asPage: Observation = {
      ...llms,
      id: 'llms-as-page',
      request: {
        ...llms.request,
        headers: [
          {
            name: 'accept',
            value:
              'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        ],
      },
    };
    const others = fixture.observations.filter((o) => o !== llms);
    const bundle = {
      ...fixture,
      observations:
        order === 'page read first'
          ? [asPage, asAgent, ...others]
          : [asAgent, asPage, ...others],
    };

    const [llmsFinding] = evaluateLlms(bundle);
    // The 403 agents got: the site's file is not readable to them.
    expect(llmsFinding?.assertions[0]).toMatchObject({
      outcome: 'unverified',
      reasonCode: 'collection.access_blocked',
      evidenceIds: ['llms-as-agent'],
    });
  },
);

/**
 * A page's `.md` twin the crawl read over HTTP (Markdown) and Chrome also
 * rendered (no body, no media type).
 *
 * Fails if someone lets the render stand in for the read: the twin looked
 * like no Markdown, and markdown-url-fallback failed a site that serves it.
 */
it('takes the plain read of a page over Chrome render of the same address', () => {
  const fixture = readFixture('foundations/complete');
  const llms = fixture.observations.find((o) =>
    o.requestedUrl.endsWith('/llms.txt'),
  );
  if (!llms) throw new Error('the fixture has no llms.txt read');
  const url = 'https://example.com/docs/guide.md';
  const markdown: Observation = {
    ...llms,
    id: 'guide-markdown',
    requestedUrl: url,
    finalUrl: url,
    response: {
      status: 200,
      headers: [{ name: 'content-type', value: 'text/markdown' }],
      text: '# Guide\n\nHow to use it.\n',
    },
  };
  const bundle = {
    ...fixture,
    observations: [rendered(url), markdown, ...fixture.observations],
  };

  expect(pageFor(bundle, url)?.id).toBe('guide-markdown');
});
