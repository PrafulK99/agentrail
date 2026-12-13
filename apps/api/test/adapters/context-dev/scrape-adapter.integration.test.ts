import { describe, expect, it } from 'vitest';

import { createContextDevScrapeAdapter } from '../../../src/adapters/context-dev/context-dev-scrape.js';
import { BlockedPageError } from '../../../src/ports/blocked-pages.js';
import { readCapture, replay } from '../research-replay.js';

/**
 * context.dev's Scrape, replayed from the captures in `fixtures/context-dev/`:
 * Buildrunner's quickstart, the docs page its collector was refused on
 * (2026-11-08), and the refused key Answers returned, which Scrape shares.
 */

const SCRAPE = readCapture('context-dev', 'scrape');
const REFUSED = {
  ...readCapture('context-dev', 'refused-key'),
  path: '/v1/web/scrape',
};
const QUICKSTART = 'https://docs.buildrunner.test/introduction/quickstart';

const readerFor = async (routes: Parameters<typeof replay>[0]) => {
  const server = await replay(routes);
  return {
    requests: server.requests,
    reader: createContextDevScrapeAdapter({
      apiKey: 'fixture-key',
      baseUrl: server.baseUrl,
    }),
  };
};

describe('context.dev scrape adapter', () => {
  // Fails if someone reads another part of the answer than the page's
  // Markdown, or asks another path.
  it('reads the page as Markdown', async () => {
    const { reader, requests } = await readerFor({
      'POST /v1/web/scrape': [SCRAPE],
    });

    const page = await reader.read(QUICKSTART);

    expect(requests).toEqual([{ method: 'POST', path: '/v1/web/scrape' }]);
    expect(page.finalUrl).toBe(QUICKSTART);
    expect(page.markdown).toContain('runs-on: buildrunner-2vcpu-ubuntu-2404');
  });

  // Fails if someone retries a refused key (it fails the same way every
  // time and is fixed by changing configuration), or drops the request id an
  // operator quotes to context.dev.
  it('reads a refused key as a failure no retry fixes, with its request id', async () => {
    const { reader } = await readerFor({ 'POST /v1/web/scrape': [REFUSED] });

    const error = await reader
      .read(QUICKSTART)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BlockedPageError);
    expect(error).toMatchObject({
      retriable: false,
      providerRef: (REFUSED.body as { request_id: string }).request_id,
    });
  });

  // Fails if someone reads a 200 as a page without checking its Markdown
  // succeeded: context.dev answers 200 for a page it could not read.
  it('reads a 200 whose Markdown failed as an unread page', async () => {
    const failed = structuredClone(SCRAPE.body) as {
      markdown: { success: boolean | null; data: string | null };
    };
    failed.markdown.success = false;
    failed.markdown.data = null;
    const { reader } = await readerFor({
      'POST /v1/web/scrape': [{ ...SCRAPE, body: failed }],
    });

    await expect(reader.read(QUICKSTART)).rejects.toMatchObject({
      name: 'BlockedPageError',
      retriable: false,
    });
  });
});
