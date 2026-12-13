import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  BrowserLogDamagedError,
  readBrowserInputs,
  readBrowserPages,
  videoStartOf,
} from '../../src/modules/simulations/browser-part.js';

/**
 * The browser part of the Buildrunner record (`fixtures/simulations/judging/
 * buildrunner-browser`): its page log and its command log as the runner
 * stored them, read a line at a time as storage hands them over.
 */
function stored(file: string) {
  return createReadStream(
    fileURLToPath(
      new URL(
        `../fixtures/simulations/judging/buildrunner-browser/${file}`,
        import.meta.url,
      ),
    ),
  );
}

describe('the browser part of a record', () => {
  // Fails if someone reads a mouse move or a release as a click, or loses
  // which screenshot shows which page: the replay would draw clicks the
  // agent never made, or show a page's frame on another page.
  it('reads the pages with their screenshots, and the one click', async () => {
    const [pages, inputs] = await Promise.all([
      readBrowserPages(stored('pages.jsonl')),
      readBrowserInputs(stored('cdp-commands.jsonl')),
    ]);
    expect(
      pages.map((page) => [
        new Date(page.atMs).toISOString(),
        page.url,
        page.screenshot,
      ]),
    ).toEqual([
      // The navigation, whose screenshot was taken once the page loaded.
      [
        '2026-11-08T22:40:20.718Z',
        'https://docs.buildrunner.test/introduction/quickstart',
        1,
      ],
      [
        '2026-11-08T22:40:36.187Z',
        'https://docs.buildrunner.test/introduction/quickstart',
        2,
      ],
      [
        '2026-11-08T22:40:41.845Z',
        'https://docs.buildrunner.test/buildrunner-runners/overview',
        3,
      ],
    ]);
    expect(inputs).toEqual([
      {
        atMs: Date.parse('2026-11-08T22:40:41.623Z'),
        kind: 'click',
        x: 160,
        y: 551,
      },
    ]);
  });
});

// Lines 1–32 of a Codex run's page log (Agentrail against Amplitude,
// 2026-11-23): one call opened four tabs at once, whose lines interleave.
describe('pages opened in several tabs at once', () => {
  // Fails if someone follows one tab only again: each tab's navigation and
  // its screenshot, split by another tab's lines, would be two pages, the
  // first with no screenshot, and each page counted as reached twice.
  it('lists each tab’s page once, with its own screenshot', async () => {
    const pages = await readBrowserPages(
      createReadStream(
        fileURLToPath(
          new URL(
            '../fixtures/simulations/browser-tabs-pages.jsonl',
            import.meta.url,
          ),
        ),
      ),
    );
    expect(
      pages.map((page) => [page.url, page.screenshot, page.arrived]),
    ).toEqual([
      ['https://www.agentrail.co/', 1, true],
      ['https://amplitude.test/', 2, true],
      // The same page drawn again: a screenshot, not an arrival.
      ['https://amplitude.test/', 3, false],
      ['https://amplitude.test/agent-analytics', 4, true],
      ['https://amplitude.test/agent-analytics', 5, false],
      ['https://www.agentrail.co/pricing', 6, true],
      ['https://www.agentrail.co/docs', 7, true],
      [
        'https://amplitude.test/docs/amplitude-ai/agent-analytics/quickstart',
        9,
        true,
      ],
      ['https://www.agentrail.co/use-cases/agent-journeys', 8, true],
    ]);
  });
});

describe('when the video started', () => {
  // Fails if someone parses the file as stored: `date` ends it with a
  // newline, and every new run's browser part would read as damaged.
  it('reads the time as the browser image writes it, newline and all', () => {
    expect(videoStartOf('2026-11-08T22:40:05.123Z\n')).toBe(
      Date.parse('2026-11-08T22:40:05.123Z'),
    );
  });

  // Fails if someone falls back to `Date.parse` alone: it reads this as a
  // date in 2001 and puts the video years out of step with the steps.
  it('calls any other text damage', () => {
    expect(() => videoStartOf('Sun Nov  8 22:40:05 UTC\n')).toThrow(
      BrowserLogDamagedError,
    );
  });
});

it('reads a browser page with literal Unicode separators in the title', async () => {
  const url = 'https://example.com/';
  const page = JSON.stringify({
    t: '2026-11-08T22:40:20.718Z',
    targetId: 'tab',
    title: 'a\u2028b\u2029c',
    url,
  });
  expect(
    await readBrowserPages(Readable.from([Buffer.from(page + '\n')])),
  ).toMatchObject([{ url }]);
});
