import { expect, it } from 'vitest';
import { browserReason, showsFile } from '../src/browser/browser-collector.js';
import { createContext } from '../src/types.js';
import { hostedUrlPolicy } from '../src/url-policy.js';

it.each([
  'response.body: Protocol error (Network.getResponseBody): No resource with given identifier found\nResponse body is not available for a response that was navigated away from. Read response.body() before triggering any navigation.',
  'cdpSession.send: Protocol error (Runtime.evaluate): Inspected target navigated or closed',
])(
  'records a page that left while it was read, instead of ending the collector: %s',
  (message) => {
    // Fails if someone drops Playwright's or Chrome's words for it:
    // duolingo.com's entry page navigated away mid-read on 2026-10-11, once
    // while its body was read and once while its WebMCP tools were, and each
    // error ended the scan.
    const context = createContext({
      urlPolicy: hostedUrlPolicy,
      scanId: '00000000-0000-4000-8000-000000000001',
      referenceTime: '2026-10-11T00:00:00.000Z',
      deadlineAt: Date.now() + 60_000,
      pageConcurrency: 1,
      network: {
        fetch,
        lookup: () => Promise.resolve([]),
        dnsServer: { address: '127.0.0.1', port: 53 },
      },
      record: () => undefined,
      stage: () => undefined,
    });
    expect(browserReason(new Error(message), context)).toBe(
      'browser.page_navigated_away',
    );
  },
);

it.each<[number, string | undefined, string | undefined, boolean]>([
  // A PDF or a video Chrome would show inline: its body is not read.
  [200, 'application/pdf', undefined, true],
  [206, 'video/mp4', undefined, true],
  // A CSV export is no document the checks read.
  [200, 'text/csv', undefined, true],
  // Content-Disposition: attachment is always a download, even for HTML or
  // untyped responses, matching the HTTP client's download classification.
  [200, 'text/html; charset=utf-8', 'attachment; filename="export.html"', true],
  [200, 'application/octet-stream', 'ATTACHMENT', true],
  // A page (including inline disposition), and an answer with no type or a
  // generic one without attachment, are Chrome's to show or download, as the
  // plain read tells them apart by their bytes.
  [200, 'text/html; charset=utf-8', undefined, false],
  [200, 'text/html; charset=utf-8', 'inline; filename="page.html"', false],
  [200, undefined, undefined, false],
  [200, 'application/octet-stream', undefined, false],
  // An error answer is read as before, whatever its type or disposition: a
  // hosted capture classifies its status (a 403 bot wall is blocked, not
  // "needs JavaScript").
  [403, 'application/octet-stream', undefined, false],
  [403, 'text/html', 'attachment', false],
  [401, 'image/png', undefined, false],
])(
  'reads a %d %s (%s) answer in Chrome as a file: %s',
  (status, type, disposition, file) => {
    const headers: Record<string, string> = {};
    if (type) headers['content-type'] = type;
    if (disposition) headers['content-disposition'] = disposition;
    expect(
      showsFile({
        ok: () => status >= 200 && status < 300,
        headers: () => headers,
      }),
    ).toBe(file);
  },
);
