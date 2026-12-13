import { expect, it } from 'vitest';
import * as engine from '../../src/index.js';
import { readFixture } from '../support/read-fixture.js';
import { siteFacts } from '../support/site-facts.js';
import { noLookups } from '../support/lookups.js';

it("keeps the scan's targets and no captured bodies in the resources", () => {
  const bundle = readFixture('foundations/complete');
  const { resources } = engine.scoreScan({
    bundle,
    siteFacts: siteFacts(),
    lookups: noLookups(),
    checkAnswers: null,
  });
  expect(resources.targets).toEqual(bundle.surfaces);
  expect(JSON.stringify(resources)).not.toContain('<html');
  expect(JSON.stringify(resources)).not.toContain('\"response\":');
});
it('requires captured link provenance, preserves unobserved endpoints, and never turns conventional metadata lineage or Auth.md values into edges', () => {
  const bundle = readFixture('foundations/complete');
  const entry = bundle.observations[0]!;
  const source = {
    ...entry,
    id: 'source',
    resourceId: 'source',
    response: {
      ...entry.response,
      headers: [{ name: 'content-type', value: 'text/html' }],
      text: '<a href="/uncaptured">Docs</a>',
    },
  };
  const conventional = {
    ...entry,
    id: 'conventional',
    resourceId: 'conventional',
    kind: 'protocol' as const,
    response: { ...entry.response, text: '{}' },
    payload: {
      metadata: {
        operation: 'oauth.authorization-server',
        sourceObservationId: 'source',
        contextUrl: entry.finalUrl,
        advertised: true,
        expectedIdentifier: null,
      },
    },
  };
  const auth = {
    ...entry,
    id: 'auth',
    resourceId: 'auth',
    kind: 'protocol' as const,
    response: {
      ...entry.response,
      headers: [{ name: 'content-type', value: 'text/markdown' }],
      text: '[endpoint](https://secret-observed.example/token)',
    },
    payload: {
      metadata: {
        operation: 'auth.instructions',
        sourceObservationId: 'source',
        contextUrl: entry.finalUrl,
        advertised: true,
        expectedIdentifier: null,
      },
    },
  };
  const { resources: presentation } = engine.scoreScan({
    siteFacts: siteFacts(),
    lookups: noLookups(),
    checkAnswers: null,
    bundle: { ...bundle, observations: [source, conventional, auth] },
  });
  expect(presentation.relationships).toHaveLength(1);
  expect(presentation.relationships[0]?.evidenceIds).toEqual(['source']);
  expect(
    presentation.resources.find(
      (r) => r.url === 'https://example.com/uncaptured',
    )?.capture,
  ).toBe('unobserved');
  expect(JSON.stringify(presentation)).not.toContain('secret-observed');
});
// Fails if found counts only captured pages, double-counts an observed URL
// or counts assets and metadata as pages found.
it('adds only distinct unobserved page links and sitemap entries to captured coverage', () => {
  const observed = 'https://example.com/start';
  const targets = [
    [observed + '#seen', 'link'],
    ['https://example.com/previous#seen', 'link'],
    ['https://example.com/docs#intro', 'link'],
    ['https://EXAMPLE.com:443/docs#details', 'sitemap'],
    ['https://docs.example.com/guide', 'sitemap'],
    ['https://example.com/only-reference', 'reference'],
    ['https://example.com/logo.PNG', 'link'],
    ['https://example.com/download.pdf?download=1', 'link'],
    ['https://example.com/spec/openapi.yaml', 'link'],
    ['https://example.com/api/swagger.json/schema', 'sitemap'],
    ['https://example.com/v3/api-docs', 'link'],
    ['https://example.com/sitemaps/docs.xml.gz', 'sitemap'],
    ['https://example.com/sitemap-index.xml', 'link'],
    ['https://example.com/robots.txt', 'link'],
    ['https://example.com/docs/llms.txt', 'link'],
    ['https://example.com/llms-full.txt', 'sitemap'],
    ['https://example.com/docs/guide.html', 'sitemap'],
  ] as const;
  const resources = targets.map(([url], index) => ({
    id: String(index),
    url,
    capture: 'unobserved' as const,
    surfaceIds: [],
  }));
  expect(
    engine.pagesFound({
      pageCoverage: {
        captured: 2,
        complete: 2,
        incomplete: 0,
        rendered: 1,
        wholeSiteTotal: null,
      },
      resources: [
        ...resources,
        { id: 'source', url: observed, capture: 'observed', surfaceIds: [] },
      ],
      observations: [
        {
          resourceId: 'source',
          sourceUrl: 'https://example.com/previous',
          evidenceId: 'evidence',
          state: 'complete',
          surfaceIds: [],
          capturedAt: '2026-12-07T00:00:00Z',
          reasonCode: null,
        },
      ],
      relationships: [
        ...targets.map(([, relation], index) => ({
          id: String(index),
          sourceResourceId: 'source',
          targetResourceId: String(index),
          relation,
          evidenceIds: ['evidence'],
        })),
        {
          id: 'missing',
          sourceResourceId: 'source',
          targetResourceId: 'missing',
          relation: 'link',
          evidenceIds: ['evidence'],
        },
      ],
    }),
  ).toBe(5);
});
