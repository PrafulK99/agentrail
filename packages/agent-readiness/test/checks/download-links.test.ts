import { expect, it } from 'vitest';
import type { Observation } from '@agentrail/readiness-contracts';
import {
  COLLECTION_REASON,
  answeredDownload,
  classifyResponseHeaders,
  parseDispositionType,
  parseMediaType,
  type UnreadBodyReason,
} from '../../src/checks/foundations/http.js';
import { scoreScan } from '../../src/index.js';
import { noLookups } from '../support/lookups.js';
import { readFixture } from '../support/read-fixture.js';
import { siteFacts } from '../support/site-facts.js';
/** A read of `url` answered 200 with `type`, whose body was not kept. */
const unread = (
  url: string,
  type: string,
  reasonCode: UnreadBodyReason,
  kind: 'http' | 'browser' = 'http',
): Observation => ({
  id: `${reasonCode}:${url}`,
  attemptId: 'attempt',
  resourceId: `${reasonCode}:${url}`,
  surfaceIds: ['website'],
  requestedUrl: url,
  finalUrl: url,
  capturedAt: '2026-11-29T00:00:00.000Z',
  kind,
  request: { method: 'GET', headers: [], bodySha256: null },
  response: {
    status: 200,
    headers: [{ name: 'content-type', value: type }],
    text: null,
  },
  state: 'unsupported',
  reasonCode,
  payload: { schemaVersion: 1, redirects: [], bodySha256: null },
});

it('counts only a plain read as an answered download, never a browser view', () => {
  const url = 'https://readiness.example.com/guide.pdf';
  expect(
    answeredDownload(
      unread(url, 'application/pdf', COLLECTION_REASON.NOT_A_PAGE),
    ),
  ).toBe(true);
  expect(
    answeredDownload(
      unread(url, 'application/zip', COLLECTION_REASON.DIGEST_ONLY),
    ),
  ).toBe(true);
  expect(
    answeredDownload(
      unread(url, 'application/pdf', COLLECTION_REASON.NOT_A_PAGE, 'browser'),
    ),
  ).toBe(false);
});

it('parses MIME types and Content-Disposition headers and classifies responses consistently', () => {
  // Fails if someone breaks WHATWG MIME parsing, RFC 6266 disposition parsing,
  // or the attachment precedence in classifyResponseHeaders.
  expect(parseMediaType('TEXT/HTML; charset="utf-8"')).toBe('text/html');
  expect(parseMediaType('application/vnd.oai.openapi+json; version=3')).toBe(
    'application/vnd.oai.openapi+json',
  );
  expect(parseMediaType('not-a-mime-type')).toBe('');
  expect(parseMediaType(null)).toBe('');

  expect(parseDispositionType('ATTACHMENT; filename="a;b.pdf"')).toBe(
    'attachment',
  );
  expect(parseDispositionType('inline; filename="preview.html"')).toBe(
    'inline',
  );
  expect(parseDispositionType('attachment filename="private.pdf"')).toBe('');
  expect(
    classifyResponseHeaders({ contentType: 'application/schema+ld+json' }),
  ).toBe('document');
  expect(parseDispositionType(undefined)).toBe('');

  expect(
    classifyResponseHeaders({
      contentType: 'text/html; charset=utf-8',
      contentDisposition: 'attachment; filename="export.html"',
    }),
  ).toBe('download');
  expect(
    classifyResponseHeaders({
      contentType: 'application/octet-stream',
      contentDisposition: 'attachment',
    }),
  ).toBe('download');
  expect(
    classifyResponseHeaders({
      contentType: 'text/html; charset=utf-8',
      contentDisposition: 'inline',
    }),
  ).toBe('document');
  expect(
    classifyResponseHeaders({
      contentType: 'application/problem+json',
    }),
  ).toBe('document');
  expect(
    classifyResponseHeaders({
      contentType: 'application/pdf',
    }),
  ).toBe('download');
  expect(
    classifyResponseHeaders({
      contentType: 'application/octet-stream',
    }),
  ).toBe('unknown');
  expect(classifyResponseHeaders({ contentType: 'invalid' })).toBe('unknown');
});

/**
 * Markdown the site serves as a download -- the homepage asked for Markdown,
 * and /agents.md, each answered 200 `text/markdown` with
 * `Content-Disposition: attachment` -- is answered, not read: the collector
 * keeps no body. Scoring it says what it cannot read, and judges nothing
 * it did not read.
 *
 * Fails if someone reads the body of a served Markdown download again in
 * markdown-frontmatter or markdown-negotiation-vary: the engine throws "the
 * evidence holds none" and the whole scan fails to score.
 */
it('scores Markdown served as a download without reading its body', () => {
  const bundle = readFixture('foundations/complete');
  const origin = 'https://example.com';
  const markdownDownload = (url: string, accept: string): Observation => ({
    ...unread(url, 'text/markdown', COLLECTION_REASON.NOT_A_PAGE),
    id: `markdown-download:${url}:${accept}`,
    resourceId: `markdown-download:${url}:${accept}`,
    request: {
      method: 'GET',
      headers: [{ name: 'accept', value: accept }],
      bodySha256: null,
    },
    response: {
      status: 200,
      headers: [
        { name: 'content-type', value: 'text/markdown; charset=utf-8' },
        { name: 'content-disposition', value: 'attachment' },
        { name: 'vary', value: 'Accept' },
      ],
      text: null,
    },
  });
  bundle.observations = [
    ...bundle.observations.filter(
      (o) => o.requestedUrl !== `${origin}/llms.txt`,
    ),
    markdownDownload(`${origin}/`, 'text/markdown'),
    markdownDownload(`${origin}/agents.md`, 'text/markdown'),
  ];

  const result = scoreScan({
    bundle,
    siteFacts: siteFacts(),
    checkAnswers: null,
    lookups: noLookups(),
  });

  const verdict = (id: string) =>
    result.checks.find((check) => check.id === id);
  expect(verdict('markdown-frontmatter')).toMatchObject({
    status: 'couldnt_check',
    reasonCode: 'collection.unreadable',
    details: { cause: 'collection.not_a_page' },
  });
  // Whether the download is real Markdown is not in the evidence: no new
  // verdict is given for it.
  expect(verdict('markdown-negotiation-vary')).toMatchObject({
    status: 'couldnt_check',
    reasonCode: 'collection.unreadable',
    details: { cause: 'collection.not_a_page' },
  });
});
