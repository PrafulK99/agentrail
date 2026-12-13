import { linkMarker, mintMarker } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import type {
  CurrentFact,
  EntityRef,
} from '../../../src/modules/brand-vaults/research/candidate.js';
import {
  alternativesWithoutMarkers,
  textWithoutMarkers,
  unmarkedUrls,
  withoutMarker,
} from '../../../src/modules/brand-vaults/research/edge-markers.js';
import { storedJobsOf } from '../../../src/modules/brand-vaults/research/research-service.js';

// Markers as the edge mints them, from fixed bytes: one response marker and
// the lanes of two of its links. A copy with its check character changed is
// no marker: the value of a site's own `h` that happens to look like one.
const MARKER = mintMarker(Uint8Array.from([9, 1, 8, 2, 7, 3, 6, 4]));
const FIRST = linkMarker(MARKER, 0);
const SECOND = linkMarker(MARKER, 1);
const NOT_A_MARKER = `${MARKER.slice(0, -1)}${MARKER.endsWith('0') ? '1' : '0'}`;

describe('withoutMarker', () => {
  // Fails if someone drops every `h` parameter (a site's own goes too),
  // keeps a marked one, or rebuilds the query with URLSearchParams, which
  // rewrites the pairs it keeps (`%20` becomes `+`). Fails too if someone
  // keeps a `'path'` host's `/h/<marker>` prefix, reads it more narrowly
  // than the published edge does (a lane written in groups), or takes off a
  // site's own `/h/` path, or an `/h/` segment deeper in the path, which the
  // edge leaves to the origin.
  it.each([
    [
      'a link lane',
      `https://docs.example.com/quickstart?h=${FIRST}`,
      'https://docs.example.com/quickstart',
    ],
    [
      'a response marker after another parameter',
      `https://example.com/pricing?plan=pro&h=${MARKER}`,
      'https://example.com/pricing?plan=pro',
    ],
    [
      'a marker before other pairs and a fragment',
      `https://example.com/search?h=${SECOND}&q=send%20email#results`,
      'https://example.com/search?q=send%20email#results',
    ],
    [
      'a site’s own short `h`',
      'https://example.com/help?h=2',
      'https://example.com/help?h=2',
    ],
    [
      'a site’s own `h` one character off a marker',
      `https://example.com/help?h=${NOT_A_MARKER}`,
      `https://example.com/help?h=${NOT_A_MARKER}`,
    ],
    [
      'a path host’s link lane',
      `https://api.example.com/h/${FIRST}/v1/emails?limit=5`,
      'https://api.example.com/v1/emails?limit=5',
    ],
    [
      'a path host’s response marker on its root',
      `https://api.example.com/h/${MARKER}`,
      'https://api.example.com/',
    ],
    [
      'a path host’s lane written in groups, as the edge still reads it',
      `https://api.example.com/h/${FIRST.match(/.{1,4}/gu)?.join('-') ?? FIRST}/v1/emails`,
      'https://api.example.com/v1/emails',
    ],
    [
      'a site’s own `/h/` path one character off a marker',
      `https://example.com/h/${NOT_A_MARKER}/x`,
      `https://example.com/h/${NOT_A_MARKER}/x`,
    ],
    [
      'an `/h/` segment past the start of the path',
      `https://example.com/docs/h/${FIRST}`,
      `https://example.com/docs/h/${FIRST}`,
    ],
  ])('%s', (_case, url, expected) => {
    expect(withoutMarker(url)).toBe(expected);
  });
});

describe('textWithoutMarkers', () => {
  // Fails if someone finds links with a prose link finder: linkify-it finds
  // none in a code span, and linkifyjs runs an attribute's link on into
  // `">`, so the marker stays. Fails too if a sentence's full stop, or a
  // Markdown link's closing parenthesis, is read as part of the marker.
  it.each([
    [
      'a Markdown link',
      `- [Sign in](https://app.example.com/auth/sign-in?h=${FIRST}): with a code`,
      '- [Sign in](https://app.example.com/auth/sign-in): with a code',
    ],
    [
      'a link that ends a sentence',
      `Read https://example.com/docs?h=${FIRST}.`,
      'Read https://example.com/docs.',
    ],
    [
      'a code span',
      `Run \`curl https://api.example.com/v1/emails?h=${SECOND}\` to send.`,
      'Run `curl https://api.example.com/v1/emails` to send.',
    ],
    [
      'an HTML attribute',
      `<a href="https://example.com/pricing?plan=pro&h=${FIRST}">Pricing</a>`,
      '<a href="https://example.com/pricing?plan=pro">Pricing</a>',
    ],
    [
      'a Markdown target whose path holds an apostrophe',
      `- [What's new](https://example.com/blog/what's-new?h=${FIRST}): the changelog`,
      "- [What's new](https://example.com/blog/what's-new): the changelog",
    ],
    [
      'a Markdown target whose path holds brackets',
      `[Item](https://example.com/docs/a[1]/b?h=${SECOND} "Item")`,
      '[Item](https://example.com/docs/a[1]/b "Item")',
    ],
    [
      'a path with parentheses',
      `[Agents](https://example.com/wiki/Agent_(software)?h=${FIRST})`,
      '[Agents](https://example.com/wiki/Agent_(software))',
    ],
    [
      'a site’s own `h` beside a marked link',
      `https://example.com/help?h=2 and https://example.com/docs?h=${SECOND}`,
      'https://example.com/help?h=2 and https://example.com/docs',
    ],
    [
      'a path host’s link in a code span, the only marker on the page',
      `Run \`curl https://api.example.com/h/${SECOND}/v1/emails\` to send.`,
      'Run `curl https://api.example.com/v1/emails` to send.',
    ],
  ])('%s', (_case, text, expected) => {
    expect(textWithoutMarkers(text)).toBe(expected);
  });
});

describe('unmarkedUrls', () => {
  // Fails if someone strips the markers without merging what they made
  // equal: one page would be asked for twice in a round.
  it('asks once for a page two lanes of one answer linked to', () => {
    expect(
      unmarkedUrls([
        { url: `https://example.com/docs?h=${FIRST}`, kind: 'page' },
        { url: `https://example.com/docs?h=${SECOND}`, kind: 'cited' },
        { url: 'https://example.com/help?h=2', kind: 'page' },
      ]),
    ).toEqual([
      { url: 'https://example.com/docs', kind: 'page' },
      { url: 'https://example.com/help?h=2', kind: 'page' },
    ]);
  });
});

describe('alternativesWithoutMarkers', () => {
  // Fails if someone strips only the page addresses: an excerpt copied from
  // the company's own marked page would not be found in our capture of it,
  // and the same page cited twice with two lanes would be read twice.
  it('takes the markers off its pages and excerpts, one page once', () => {
    expect(
      alternativesWithoutMarkers([
        {
          name: 'Dockyard',
          domain: 'dockyard-dev.test',
          page: null,
          why: 'Both replace GitHub-hosted runners.',
          line: null,
          sources: [
            {
              url: `https://example.com/compare?h=${FIRST}`,
              excerpts: [`See https://example.com/faq?h=${SECOND}.`],
            },
            {
              url: `https://example.com/compare?h=${SECOND}`,
              excerpts: ['Faster builds.'],
            },
          ],
          confidence: 'high',
        },
      ]),
    ).toEqual([
      {
        name: 'Dockyard',
        domain: 'dockyard-dev.test',
        page: null,
        why: 'Both replace GitHub-hosted runners.',
        line: null,
        sources: [
          {
            url: 'https://example.com/compare',
            excerpts: ['See https://example.com/faq.', 'Faster builds.'],
          },
        ],
        confidence: 'high',
      },
    ]);
  });
});

describe('a stored job’s pages', () => {
  const job: EntityRef = { kind: 'capability', key: 'send-an-email' };
  const fact = (
    id: string,
    attribute: CurrentFact['attribute'],
    value: CurrentFact['value'],
    options: { link?: EntityRef; url?: string } = {},
  ): CurrentFact => ({
    id,
    entity: job,
    attribute,
    value,
    link: options.link ?? null,
    status: 'live',
    statusChangedBy: null,
    evidence:
      options.url === undefined
        ? []
        : [
            {
              origin: 'model',
              url: options.url,
              captureId: null,
              privateUrl: null,
              privateSha256: null,
              simulationRunId: null,
              attemptId: null,
              attemptScope: null,
              provider: null,
              confidence: null,
              excerpt: null,
            },
          ],
  });

  // Fails if someone reads a stored job's pages as its steps cite them: a
  // step drawn from a marked page before research took markers off would
  // have that page captured, and its steps asked, at the marked address.
  it('reads the pages its stored steps cite without their markers', () => {
    const [stored] = storedJobsOf([
      fact('00000000-0000-4000-8000-0000000000c1', 'job', {
        text: 'Send an email',
      }),
      fact(
        '00000000-0000-4000-8000-0000000000c2',
        'belongs_to',
        {},
        { link: { kind: 'product', key: 'emails' } },
      ),
      ...[FIRST, SECOND].map((lane, index) =>
        fact(
          `00000000-0000-4000-8000-0000000000d${String(index)}`,
          'documented_step',
          { order: index + 1, kind: 'api_call', action: 'Send' },
          { url: `https://example.com/docs/send?h=${lane}` },
        ),
      ),
    ]);

    expect(stored?.pages).toEqual(['https://example.com/docs/send']);
  });
});
