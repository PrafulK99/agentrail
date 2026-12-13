import type {
  ReadinessRelationship,
  ReadinessResource,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { resourceMapPage } from '../../src/modules/agent-readiness/resource-map-policy.js';

const resource = (id: string, url: string | null): ReadinessResource => ({
  id,
  url,
  surfaceIds: ['website'],
  capture: 'observed',
});
const relationship = (
  sourceResourceId: string,
  targetResourceId: string,
  relation: ReadinessRelationship['relation'] = 'link',
): ReadinessRelationship => ({
  id: JSON.stringify([sourceResourceId, targetResourceId, relation]),
  sourceResourceId,
  targetResourceId,
  relation,
  evidenceIds: ['evidence'],
});
const urlsOf = (resources: readonly ReadinessResource[]) =>
  new Map(resources.map((one) => [one.id, one.url]));

describe("a scan's resource map", () => {
  it('shows one URL requested several ways as one row, with each link once', () => {
    // The home page fetched as HTML and rendered in a browser, both linking
    // to the docs; the HTML one also lists the docs in its sitemap. Nothing
    // came back for the docs: one request was held back, the other was still
    // queued when the time ran out.
    const resources = [
      resource('home-html', 'https://acme.test/'),
      resource('home-browser', 'https://acme.test/'),
      resource('docs-html', 'https://acme.test/docs'),
      resource('docs-browser', 'https://acme.test/docs'),
    ];
    const map = resourceMapPage(
      {
        resources,
        observations: [
          { resourceId: 'home-html', state: 'complete' },
          { resourceId: 'home-browser', state: 'missing' },
          { resourceId: 'docs-html', state: 'blocked' },
          { resourceId: 'docs-browser', state: 'truncated' },
        ],
        relationships: [
          relationship('home-html', 'docs-html'),
          relationship('home-html', 'docs-browser'),
          relationship('home-browser', 'docs-html'),
          relationship('home-html', 'docs-html', 'sitemap'),
        ],
        graphComplete: true,
        resourceUrls: urlsOf(resources),
      },
      { from: 0, limit: 50 },
    );
    expect(map.items).toEqual([
      {
        url: 'https://acme.test/',
        resourceId: null,
        fetched: true,
        links: [
          { url: 'https://acme.test/docs', resourceId: null, relation: 'link' },
          {
            url: 'https://acme.test/docs',
            resourceId: null,
            relation: 'sitemap',
          },
        ],
      },
      {
        url: 'https://acme.test/docs',
        resourceId: null,
        fetched: false,
        links: [],
      },
    ]);
  });

  it('lists a resource with no URL as a row of its own, by its id, after the pages', () => {
    const resources = [
      resource('dns', null),
      resource('home', 'https://acme.test/'),
    ];
    const map = resourceMapPage(
      {
        resources,
        observations: [
          { resourceId: 'dns', state: 'complete' },
          { resourceId: 'home', state: 'complete' },
        ],
        relationships: [relationship('home', 'dns', 'reference')],
        graphComplete: true,
        resourceUrls: urlsOf(resources),
      },
      { from: 0, limit: 50 },
    );
    expect(map.items).toEqual([
      {
        url: 'https://acme.test/',
        resourceId: null,
        fetched: true,
        links: [{ url: null, resourceId: 'dns', relation: 'reference' }],
      },
      { url: null, resourceId: 'dns', fetched: true, links: [] },
    ]);
  });

  it('runs each page on from the cursor, so every row is read once', () => {
    const resources = ['a', 'b', 'c'].map((path) =>
      resource(path, `https://acme.test/${path}`),
    );
    const scan = {
      resources,
      observations: [],
      relationships: [],
      graphComplete: false,
      resourceUrls: urlsOf(resources),
    };
    const first = resourceMapPage(scan, { from: 0, limit: 2 });
    expect(first).toMatchObject({
      nextCursor: '2',
      total: 3,
      graphComplete: false,
    });
    const rest = resourceMapPage(scan, {
      from: Number(first.nextCursor),
      limit: 2,
    });
    expect(rest.nextCursor).toBeNull();
    expect([...first.items, ...rest.items].map((row) => row.url)).toEqual([
      'https://acme.test/a',
      'https://acme.test/b',
      'https://acme.test/c',
    ]);
  });
});
// Fails if the map searches or counts only the current page, or applies the
// host and fetched filters after cutting the page.
it('counts a search across hosts and pages while paging one filtered host', () => {
  const resources = [
    resource('a', 'https://docs.example.com/Guide-a'),
    resource('b', 'https://docs.example.com/guide-b'),
    resource('c', 'https://docs.example.com/guide-c'),
    resource('d', 'https://example.com/guide-d'),
    resource('e', 'https://example.com/guide-e'),
    resource('f', 'https://docs.example.com/home'),
    resource('g', 'https://www.example.com/guide-g'),
  ];
  const scan = {
    resources,
    observations: [
      { resourceId: 'a', state: 'complete' as const },
      { resourceId: 'd', state: 'missing' as const },
      { resourceId: 'g', state: 'complete' as const },
    ],
    relationships: [relationship('b', 'f')],
    graphComplete: true,
    resourceUrls: urlsOf(resources),
  };
  const filters = {
    q: 'GUIDE',
    fetched: false,
    host: 'docs.example.com',
    limit: 1,
  };
  const first = resourceMapPage(scan, { ...filters, from: 0 });
  expect(first).toMatchObject({
    counts: { all: 6, fetched: 3, notFetched: 3 },
    hosts: [
      { host: 'docs.example.com', pages: 2, fetched: 0 },
      { host: 'example.com', pages: 1, fetched: 0 },
    ],
    total: 2,
    items: [
      {
        url: 'https://docs.example.com/guide-b',
        fetched: false,
        links: [{ url: 'https://docs.example.com/home', relation: 'link' }],
      },
    ],
    nextCursor: '1',
  });
  const rest = resourceMapPage(scan, {
    ...filters,
    from: Number(first.nextCursor),
  });
  expect(rest.items.map((row) => row.url)).toEqual([
    'https://docs.example.com/guide-c',
  ]);
  expect(rest.nextCursor).toBeNull();
  expect(rest.counts).toEqual(first.counts);
  expect(rest.hosts).toEqual(first.hosts);
  expect(
    resourceMapPage(scan, { q: 'guide', fetched: true, from: 0, limit: 1 })
      .hosts,
  ).toEqual([
    { host: 'docs.example.com', pages: 1, fetched: 1 },
    { host: 'example.com', pages: 1, fetched: 1 },
    { host: 'www.example.com', pages: 1, fetched: 1 },
  ]);
});
