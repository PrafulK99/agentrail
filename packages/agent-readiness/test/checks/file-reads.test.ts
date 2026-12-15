import { expect, it } from 'vitest';
import type { Observation } from '@agentrail/readiness-contracts';
import { pageFor } from '../../src/checks/foundations/http.js';
import { rootFile } from '../../src/checks/foundations/site-file-checks.js';
import { evaluateLlms } from '../../src/checks/foundations/llms.js';
import { sitemapObservationUrls } from '../../src/checks/foundations/sitemap.js';
import { PAGE_ACCEPT, scoreScan } from '../../src/index.js';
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
            value: PAGE_ACCEPT,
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
 * The same CDN, with robots.txt, the sitemap and llms.txt all linked from
 * the site's pages: each is read as an agent reads it (403) and as a page
 * the crawl followed (200), in either order. Scored whole, so the findings
 * that read these files and the root-file llms check are covered (the
 * sitemap check stops at the refused robots.txt; the next test covers it).
 *
 * Fails if someone judges any of these files on a read the crawl made as a
 * page when the read made as an agent exists (in `fileReads`, `fileFor` or
 * the root-file lookup): that check cites the page read, and the site gets
 * credit for files agents are refused, differently from scan to scan.
 */
it.each(['page reads first', 'agent reads first'])(
  'scores robots.txt, the sitemap and llms.txt on the reads made as an agent, with the %s',
  (order) => {
    const fixture = readFixture('foundations/complete');
    const files = ['/robots.txt', '/sitemap.xml', '/llms.txt'];
    const reads = files.map((path) => {
      const read = fixture.observations.find(
        (o) => o.kind === 'http' && new URL(o.requestedUrl).pathname === path,
      );
      if (!read) throw new Error(`the fixture has no ${path} read`);
      return read;
    });
    const asAgent = reads.map((read, i): Observation => ({
      ...read,
      id: `as-agent-${i}`,
      request: {
        ...read.request,
        headers: [{ name: 'accept', value: 'text/plain, application/xml' }],
      },
      response: { status: 403, headers: [], text: 'Forbidden' },
      state: 'blocked',
      reasonCode: 'destination.access_blocked',
    }));
    const asPage = reads.map((read, i): Observation => ({
      ...read,
      id: `as-page-${i}`,
      request: {
        ...read.request,
        headers: [{ name: 'accept', value: PAGE_ACCEPT }],
      },
    }));
    const others = fixture.observations.filter((o) => !reads.includes(o));
    const bundle = {
      ...fixture,
      observations:
        order === 'page reads first'
          ? [...asPage, ...asAgent, ...others]
          : [...asAgent, ...asPage, ...others],
    };

    const result = scoreScan({
      bundle,
      siteFacts: siteFacts(),
      checkAnswers: null,
      lookups: noLookups(),
    });
    const fileChecks = [
      'foundation.robots',
      'foundation.sitemap',
      'foundation.llms',
      'protocol.ai-bot-rules',
    ];
    const cited = result.findings
      .filter((f) => fileChecks.includes(f.checkId))
      .flatMap((f) => [
        ...f.evidenceIds,
        ...f.assertions.flatMap((a) => a.evidenceIds),
      ]);
    expect(cited.filter((id) => id.startsWith('as-page-'))).toEqual([]);
    expect(cited).toEqual(
      expect.arrayContaining(['as-agent-0', 'as-agent-1', 'as-agent-2']),
    );
    // The root-file check reads llms.txt where it lives: agents get a 403.
    expect(
      result.checks.find((c) => c.id === 'llms-txt-formatting'),
    ).toMatchObject({ reasonCode: 'collection.unreadable' });
  },
);

/**
 * robots.txt read as an agent reads it, and the sitemap it names refused to
 * that read (403) but served to the page read the crawl made after a link
 * (200), in either order.
 *
 * Fails if someone finds the sitemap among every read of its address again
 * (`sitemapsOf`): the sitemap check passes on the page read, and the site
 * gets credit for a sitemap agents are refused.
 */
it.each(['page read first', 'agent read first'])(
  'judges the sitemap on the read made as an agent, with the %s',
  (order) => {
    const fixture = readFixture('foundations/complete');
    const sitemap = fixture.observations.find(
      (o) =>
        o.kind === 'http' &&
        new URL(o.requestedUrl).pathname === '/sitemap.xml',
    );
    if (!sitemap) throw new Error('the fixture has no /sitemap.xml read');
    const asAgent: Observation = {
      ...sitemap,
      id: 'sitemap-as-agent',
      response: { status: 403, headers: [], text: 'Forbidden' },
      state: 'blocked',
      reasonCode: 'destination.access_blocked',
    };
    const asPage: Observation = {
      ...sitemap,
      id: 'sitemap-as-page',
      request: {
        ...sitemap.request,
        headers: [{ name: 'accept', value: PAGE_ACCEPT }],
      },
    };
    const others = fixture.observations.filter((o) => o !== sitemap);
    const bundle = {
      ...fixture,
      observations:
        order === 'page read first'
          ? [asPage, asAgent, ...others]
          : [asAgent, asPage, ...others],
    };

    const result = scoreScan({
      bundle,
      siteFacts: siteFacts(),
      checkAnswers: null,
      lookups: noLookups(),
    });
    const check = result.checks.find((c) => c.id === 'sitemap');
    // Agents are refused the sitemap, so the check cannot credit it.
    expect(check).toMatchObject({
      status: 'couldnt_check',
      reasonCode: 'collection.unreadable',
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

/**
 * robots.txt asked for as an agent at one host and redirected to the host
 * the entry page landed on, and also read as a page there by the crawl.
 *
 * Fails if someone finds the file by its requested address among every read
 * before looking at where agent reads landed: the crawl's page read of the
 * landed address wins over the agent's redirected read.
 */
it("finds a root file at the agent read's redirect before the crawl's page read of that address", () => {
  const fixture = readFixture('foundations/complete');
  const robots = fixture.observations.find(
    (o) =>
      o.kind === 'http' && o.requestedUrl === 'https://example.com/robots.txt',
  );
  if (!robots) throw new Error('the fixture has no robots.txt read');
  const asAgent: Observation = {
    ...robots,
    id: 'robots-as-agent',
    requestedUrl: 'https://example.org/robots.txt',
    finalUrl: 'https://example.com/robots.txt',
    request: {
      ...robots.request,
      headers: [{ name: 'accept', value: 'text/plain' }],
    },
  };
  const asPage: Observation = {
    ...robots,
    id: 'robots-as-page',
    request: {
      ...robots.request,
      headers: [{ name: 'accept', value: PAGE_ACCEPT }],
    },
  };
  const bundle = {
    ...fixture,
    observations: [
      asPage,
      asAgent,
      ...fixture.observations.filter((o) => o !== robots),
    ],
  };

  expect(rootFile(bundle, '/robots.txt')?.id).toBe('robots-as-agent');
});
