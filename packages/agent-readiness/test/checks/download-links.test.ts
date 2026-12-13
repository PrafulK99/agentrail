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
