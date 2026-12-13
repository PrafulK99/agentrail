import { expect, it } from 'vitest';
import { evaluateFamily } from '../support/families.js';
import {
  parseRobots,
  robotsAllows,
} from '../../src/checks/foundations/robots.js';
import { parseLinkFields } from '../../src/checks/foundations/links.js';
import { parseSitemap } from '../../src/checks/foundations/sitemap.js';
import { llmsIndexFor } from '../../src/checks/foundations/llms.js';
import { soft404Similarity } from '../../src/checks/foundations/http.js';
import { readFixture } from '../support/read-fixture.js';
const pageChecks = [
  'foundation.http',
  'foundation.navigation',
  'foundation.readability',
  'foundation.structure',
];

it.each([
  'http',
  'robots',
  'sitemap',
  'links',
  'markdown',
  'llms',
  'structured-data',
  'document-structure',
])('evaluates complete, invalid, missing and blocked %s evidence', (family) => {
  for (const fixture of ['complete', 'invalid', 'missing', 'challenge']) {
    const findings = evaluateFamily(
      family,
      readFixture('foundations/' + fixture),
    );
    expect(findings.length).toBeGreaterThan(0);
    if (fixture === 'complete')
      expect(findings.some((f) => f.outcome === 'pass')).toBe(true);
    // A 403 entry page: agents can't get in, so the page checks fail with
    // that cause; checks of other files stay unchecked.
    if (fixture === 'challenge')
      for (const f of findings)
        expect(f, f.checkId).toMatchObject(
          pageChecks.includes(f.checkId)
            ? { outcome: 'fail', reasonCode: 'access.http_403' }
            : { outcome: 'unverified' },
        );
  }
});
it('does not credit a JS shell and treats no interactive controls as not applicable', () => {
  expect(
    evaluateFamily('markdown', readFixture('foundations/js-only')).flatMap(
      (f) => f.assertions,
    ),
  ).toContainEqual(
    expect.objectContaining({ id: 'main-text', outcome: 'fail' }),
  );
  expect(
    evaluateFamily(
      'document-structure',
      readFixture('foundations/no-controls'),
    ).flatMap((f) => f.assertions),
  ).toContainEqual(
    expect.objectContaining({ id: 'control-names', outcome: 'not_applicable' }),
  );
});
it('merges exact robots groups, ignores unknown records, normalizes octets and gives allow equal precedence', () => {
  const policy = parseRobots(
    'User-agent: *\nDisallow: /\nUser-agent: Agentrail-Readiness\nDisallow: /private\nSitemap: https://example.com/map.xml\nUser-agent: Agentrail-Readiness\nAllow: /private/public$\nDisallow: /caf%C3%A9\nDisallow: /%62locked\nAllow: /blocked\nDisallow: /*.pdf$',
  );
  expect(
    [
      '/',
      '/private',
      '/private/public',
      '/private/public/a',
      '/café',
      '/blocked',
      '/file.pdf',
      '/file.pdf?a=1',
    ].map((path) => robotsAllows(policy, 'Agentrail-Readiness', path)),
  ).toEqual([true, false, true, false, false, true, false, true]);
  expect(robotsAllows(policy, 'GPTBot', '/')).toBe(false);
});
it('parses Link quoted commas, first rel, repeated language and anchored contexts', () => {
  const parsed = parseLinkFields(
    [
      '</docs?a=1>; rel="help alternate"; title="Docs, examples"; hreflang=en; hreflang=fr; rel=next, <guide.md>; rel=alternate; type="text/markdown"; anchor="/docs/"',
    ],
    'https://example.com/start',
  );
  expect(parsed.complete).toBe(true);
  expect(
    parsed.links.map((l) => ({
      url: l.url,
      context: l.context,
      rel: l.relations,
    })),
  ).toEqual([
    {
      url: 'https://example.com/docs?a=1',
      context: 'https://example.com/start',
      rel: ['help', 'alternate'],
    },
    {
      url: 'https://example.com/guide.md',
      context: 'https://example.com/docs/',
      rel: ['alternate'],
    },
  ]);
  expect(
    parsed.links[0]?.parameters.filter((p) => p.name === 'hreflang'),
  ).toHaveLength(2);
});
it('never expands external XML entities', () => {
  expect(
    parseSitemap(
      '<!DOCTYPE x [<!ENTITY e SYSTEM "https://example.com/private">]><urlset>&e;</urlset>',
    ).state,
  ).toBe('unsupported');
});
it('uses the most specific llms index and does not let a subpath cover siblings', () => {
  expect(
    llmsIndexFor(
      ['https://example.com/llms.txt', 'https://example.com/docs/llms.txt'],
      'https://example.com/docs/start',
    ),
  ).toBe('https://example.com/docs/llms.txt');
  expect(
    llmsIndexFor(
      ['https://example.com/docs/llms.txt'],
      'https://example.com/docs-other',
    ),
  ).toBeNull();
  // An MCP host can land on /docs/mcp, and the collector asks for
  // /docs/mcp/llms.txt there.
  expect(
    llmsIndexFor(
      ['https://example.com/llms.txt', 'https://example.com/docs/mcp/llms.txt'],
      'https://example.com/docs/mcp',
    ),
  ).toBe('https://example.com/docs/mcp/llms.txt');
});
it('keeps the soft-404 heuristic bounded by minimum text and a 0.9 Jaccard threshold', () => {
  const words = Array.from({ length: 20 }, (_, i) => 'word' + i).join(' ');
  expect(soft404Similarity('short', 'short')).toBe(false);
  expect(soft404Similarity(words, words + ' extra')).toBe(true);
  expect(soft404Similarity(words, words + ' extra another third')).toBe(false);
});
it('bounds hostile robots wildcard work without regex backtracking', () => {
  const policy = parseRobots(
    'User-agent: *\nDisallow: /' +
      Array.from({ length: 600 }, () => '*a').join('') +
      'b',
  );
  expect(
    robotsAllows(policy, 'Agentrail-Readiness', '/' + 'a'.repeat(1000)),
  ).not.toBe(false);
});
it('does not credit missing XML locations, external sitemap scope or unknown JSON-LD context', () => {
  expect(
    parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><lastmod>2026-09-10</lastmod></url></urlset>',
    ).state,
  ).toBe('invalid');
  const base = readFixture('foundations/complete');
  const bundle = {
    ...base,
    observations: base.observations.map((o) =>
      o.requestedUrl.endsWith('/sitemap.xml')
        ? {
            ...o,
            response: {
              ...o.response,
              text: '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://other.example/docs</loc></url></urlset>',
            },
          }
        : o,
    ),
  };
  expect(evaluateFamily('sitemap', bundle)).toContainEqual(
    expect.objectContaining({
      outcome: 'unverified',
      reasonCode: 'sitemap.unsupported',
    }),
  );
  const context = {
    ...base,
    observations: base.observations.map((o) =>
      o.requestedUrl === 'https://example.com/'
        ? {
            ...o,
            response: {
              ...o.response,
              text: '<script type="application/ld+json">{"@context":"https://unknown.example/context","@type":"WebSite","name":"Looks familiar"}</script>',
            },
          }
        : o,
    ),
  };
  expect(evaluateFamily('structured-data', context)).toContainEqual(
    expect.objectContaining({ outcome: 'unverified' }),
  );
});
it('does not treat hidden controls as interactive or reject image labels', () => {
  const base = readFixture('foundations/no-controls');
  const bundle = {
    ...base,
    observations: base.observations.map((o) => ({
      ...o,
      response: {
        ...o.response,
        text: '<main><h1>Title</h1><p>Content</p><div hidden><button></button></div><button><img alt="Search" src="search.svg"></button><button><svg><title></title><text>Menu</text></svg></button></main>',
      },
    })),
  };
  expect(
    evaluateFamily('document-structure', bundle).flatMap((f) => f.assertions),
  ).toContainEqual(
    expect.objectContaining({ id: 'control-names', outcome: 'pass' }),
  );
});
it('counts sitemap locations the scan did not fetch neither for nor against', () => {
  const base = readFixture('foundations/complete');
  const bundle = {
    ...base,
    observations: base.observations
      .map((o) =>
        o.requestedUrl.endsWith('/sitemap.xml')
          ? {
              ...o,
              response: {
                ...o.response,
                text: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
              },
            }
          : o,
      )
      .concat([
        {
          ...base.observations[0]!,
          id: 'child',
          resourceId: 'child',
          requestedUrl: 'https://example.com/child.xml',
          finalUrl: 'https://example.com/child.xml',
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/xml' }],
            text: '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/unobserved</loc></url></urlset>',
          },
        },
      ]),
  };
  expect(
    evaluateFamily('links', bundle).flatMap((f) => f.assertions),
  ).toContainEqual(
    expect.objectContaining({
      id: 'sitemap-locations',
      outcome: 'not_applicable',
      reasonCode: 'navigation.no_reached_targets',
    }),
  );
});
it('does not misclassify a valid non-sitemap XML representation as a broken sitemap', () => {
  const base = readFixture('foundations/complete');
  const source = base.observations[0];
  if (!source) throw new Error('fixture');
  const bundle = {
    ...base,
    observations: [
      ...base.observations,
      {
        ...source,
        id: 'feed',
        resourceId: 'feed',
        requestedUrl: 'https://example.com/feed.xml',
        finalUrl: 'https://example.com/feed.xml',
        response: {
          status: 200,
          headers: [{ name: 'content-type', value: 'application/xml' }],
          text: '<?xml version="1.0"?><rss version="2.0"><channel><title>Example</title></channel></rss>',
        },
      },
    ],
  };
  expect(
    evaluateFamily('http', bundle).every((f) => f.outcome === 'pass'),
  ).toBe(true);
  expect(
    evaluateFamily('sitemap', bundle).some((f) => f.resourceId === 'feed'),
  ).toBe(false);
});
it('keeps uncollected optional protocols unverified rather than declaring them unadvertised', () => {
  const bundle = readFixture('foundations/no-controls');
  expect(evaluateFamily('llms', bundle)).toContainEqual(
    expect.objectContaining({
      outcome: 'unverified',
      reasonCode: 'collection.not_observed',
    }),
  );
});
it('keeps an empty robots rule as a group boundary without making it restrictive', () => {
  const policy = parseRobots(
    'User-agent: Alpha\nDisallow:\nUser-agent: Beta\nDisallow: /',
  );
  expect(robotsAllows(policy, 'Alpha', '/')).toBe(true);
  expect(robotsAllows(policy, 'Beta', '/')).toBe(false);
});

it.each([
  '# Docs\n\nUse <kbd>Enter</kbd> to continue.',
  '# Docs\n\n<div>Public instructions.</div>',
  '# Docs\n\n```html\n<html>Example code</html>\n```',
])(
  'accepts CommonMark embedded HTML without mistaking it for a document fallback: %s',
  (text) => {
    const base = readFixture('foundations/complete');
    const bundle = {
      ...base,
      observations: base.observations.map((o) =>
        o.requestedUrl.endsWith('/docs.md')
          ? { ...o, response: { ...o.response, text } }
          : o,
      ),
    };
    expect(
      evaluateFamily('markdown', bundle).find(
        (f) => f.checkId === 'foundation.markdown',
      ),
    ).toMatchObject({ outcome: 'pass', reasonCode: 'markdown.complete' });
    expect(
      evaluateFamily('http', bundle).flatMap((f) => f.assertions),
    ).toContainEqual(
      expect.objectContaining({ id: 'response-identity', outcome: 'pass' }),
    );
  },
);
it('extracts nested H1 text and reference links from the current llms consumer', () => {
  const base = readFixture('foundations/complete');
  const bundle = {
    ...base,
    observations: base.observations.map((o) =>
      o.requestedUrl.endsWith('/llms.txt')
        ? {
            ...o,
            response: {
              ...o.response,
              text: '# **Example**\n\n[Guide][g]\n\n[g]: /docs',
            },
          }
        : o,
    ),
  };
  expect(evaluateFamily('llms', bundle)).toContainEqual(
    expect.objectContaining({ outcome: 'pass', reasonCode: 'llms.complete' }),
  );
});
it.each(['marker', 'malformed-header'])(
  'does not credit a valid sitemap with incomplete %s discovery',
  (source) => {
    const base = readFixture('foundations/complete');
    const bundle = {
      ...base,
      observations: base.observations.map((o) =>
        o.requestedUrl === 'https://example.com/'
          ? {
              ...o,
              response: {
                ...o.response,
                headers: [
                  ...o.response.headers,
                  { name: 'link', value: '</sitemap.xml>; rel=sitemap' },
                  ...(source === 'marker'
                    ? [
                        {
                          name: 'x-agentrail-link-coverage',
                          value: 'incomplete',
                        },
                      ]
                    : source === 'malformed-header'
                      ? [{ name: 'link', value: '<unfinished' }]
                      : []),
                ],
              },
            }
          : o,
      ),
    };
    expect(
      evaluateFamily('links', bundle).flatMap((f) => f.assertions),
    ).toContainEqual(
      expect.objectContaining({
        id: 'sitemap-locations',
        outcome: 'unverified',
      }),
    );
  },
);
it.each([
  ['scalar', 'Example', 'pass', 'structured-data.complete'],
  ['array', ['Example', 'Alternative'], 'pass', 'structured-data.complete'],
  ['value', { '@value': 'Example' }, 'pass', 'structured-data.complete'],
  ['invalid scalar', 42, 'fail', 'structured-data.invalid_document'],
  [
    'invalid value',
    { '@value': 42 },
    'fail',
    'structured-data.invalid_document',
  ],
  [
    'language value',
    { '@value': 'Example', '@language': 'en' },
    'unverified',
    'structured-data.unsupported',
  ],
  [
    'node reference',
    { '@id': 'https://example.com/name' },
    'unverified',
    'structured-data.unsupported',
  ],
])(
  'classifies the supported/invalid/unsupported JSON-LD %s encoding',
  (_label, name, outcome, reasonCode) => {
    const base = readFixture('foundations/no-controls');
    const bundle = {
      ...base,
      observations: base.observations.map((o) => ({
        ...o,
        response: {
          ...o.response,
          text:
            '<script type="application/ld+json">' +
            JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'WebSite',
              name,
            }) +
            '</script>',
        },
      })),
    };
    expect(evaluateFamily('structured-data', bundle)).toContainEqual(
      expect.objectContaining({ outcome, reasonCode }),
    );
  },
);
it('associates each target with its most specific llms index rather than every captured index', () => {
  const base = readFixture('foundations/complete');
  const root = base.observations.find((o) =>
    o.requestedUrl.endsWith('/llms.txt'),
  );
  if (!root) throw new Error('fixture');
  const bundle = {
    ...base,
    surfaces: [
      ...base.surfaces,
      {
        id: 'docs',
        kind: 'docs' as const,
        url: 'https://example.com/docs/start',
      },
    ],
    observations: [
      ...base.observations,
      {
        ...root,
        id: 'subpath-index',
        resourceId: 'subpath-index',
        requestedUrl: 'https://example.com/docs/llms.txt',
        finalUrl: 'https://example.com/docs/llms.txt',
        response: { ...root.response, text: '# Docs' },
      },
    ],
  };
  expect(
    evaluateFamily('llms', bundle).map((f) => ({
      target: f.resourceId,
      evidence: f.evidenceIds,
    })),
  ).toEqual([
    { target: 'https://example.com/', evidence: ['/llms.txt'] },
    { target: 'https://example.com/docs/start', evidence: ['subpath-index'] },
  ]);
});

const invalidMissingAssertions: Record<
  string,
  { invalid: string[]; missing: string[] }
> = {
  http: {
    invalid: [
      'entry-access:pass:http.entry_access',
      'response-identity:fail:http.invalid_representation',
    ],
    missing: [
      'entry-access:fail:http.entry_access',
      'response-identity:pass:http.response_identity',
    ],
  },
  robots: {
    invalid: ['document:fail:robots.invalid_document'],
    missing: ['document:not_applicable:robots.missing'],
  },
  sitemap: {
    invalid: ['document:fail:sitemap.invalid_document'],
    missing: ['document:not_applicable:sitemap.missing'],
  },
  links: {
    invalid: [
      'working-links:fail:navigation.broken_target',
      'sitemap-locations:not_applicable:sitemap.not_advertised',
    ],
    missing: [
      'working-links:not_applicable:navigation.no_reached_targets',
      'sitemap-locations:unverified:sitemap.discovery_incomplete',
    ],
  },
  markdown: {
    invalid: [
      'main-text:pass:content.main_text',
      'document:fail:markdown.invalid_document',
    ],
    missing: [
      'main-text:fail:content.main_text',
      'document:not_applicable:markdown.missing',
    ],
  },
  llms: {
    invalid: ['document:fail:llms.invalid_document'],
    missing: ['document:fail:llms.missing'],
  },
  'structured-data': {
    invalid: [
      'document:fail:structured-data.invalid_document',
      'document:unverified:structured-data.unsupported',
    ],
    missing: ['document:not_applicable:structured-data.missing'],
  },
  'document-structure': {
    invalid: [
      'headings:fail:document.headings',
      'landmarks:pass:document.landmarks',
      'control-names:fail:document.control_names',
    ],
    missing: [
      'headings:fail:document.headings',
      'landmarks:fail:document.landmarks',
      'control-names:not_applicable:document.control_names',
    ],
  },
};
it.each(Object.entries(invalidMissingAssertions))(
  'enforces exact invalid and missing %s assertions',
  (family, expected) => {
    for (const fixture of ['invalid', 'missing'] as const) {
      const assertions = evaluateFamily(
        family,
        readFixture('foundations/' + fixture),
      )
        .flatMap((f) => f.assertions)
        .map((a) => `${a.id}:${a.outcome}:${a.reasonCode}`)
        .sort();
      expect(assertions, `${family}/${fixture}`).toEqual(
        [...expected[fixture]].sort(),
      );
    }
  },
);
it.each(['missing', 'blocked'] as const)(
  'selects root fallback only for a captured missing subpath index (%s)',
  (state) => {
    const bundle = readFixture('foundations/complete');
    const root = bundle.observations.find((o) =>
      o.requestedUrl.endsWith('/llms.txt'),
    )!;
    const amended = {
      ...bundle,
      surfaces: [
        {
          id: 'docs',
          kind: 'docs' as const,
          url: 'https://example.com/docs/start',
        },
      ],
      observations: [
        ...bundle.observations,
        {
          ...root,
          id: 'subpath-index',
          resourceId: 'subpath-index',
          requestedUrl: 'https://example.com/docs/llms.txt',
          finalUrl: 'https://example.com/docs/llms.txt',
          state,
          response: {
            ...root.response,
            status: state === 'missing' ? 404 : 403,
            text: null,
          },
        },
      ],
    };
    expect(evaluateFamily('llms', amended)).toEqual([
      expect.objectContaining({
        resourceId: 'https://example.com/docs/start',
        outcome: state === 'missing' ? 'pass' : 'unverified',
        evidenceIds: [state === 'missing' ? '/llms.txt' : 'subpath-index'],
      }),
    ]);
  },
);

it('keeps unexpanded raw HTML links in Markdown explicitly unverified', () => {
  const bundle = readFixture('foundations/complete');
  const amended = {
    ...bundle,
    observations: bundle.observations.map((o) =>
      o.requestedUrl.endsWith('/docs.md')
        ? {
            ...o,
            response: {
              ...o.response,
              text: '# Guide\n\n<a href="/unexpanded">Reference</a>',
            },
          }
        : o,
    ),
  };
  expect(evaluateFamily('markdown', amended)).toContainEqual(
    expect.objectContaining({
      checkId: 'foundation.markdown',
      outcome: 'unverified',
      reasonCode: 'markdown.truncated',
    }),
  );
});
it('keeps reading a Link field past a target that does not parse', () => {
  const parsed = parseLinkFields(
    ['<http://[::1>; rel="a", <https://example.com/b>; rel="next"'],
    'https://example.com/',
  );
  expect(parsed.complete).toBe(false);
  expect(parsed.links.map((l) => l.url)).toEqual(['https://example.com/b']);
});
