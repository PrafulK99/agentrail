import { describe, expect, it } from 'vitest';

import type { BrowserPage } from '../../src/modules/simulations/browser-part.js';
import { buildJourney } from '../../src/modules/simulations/journey-building.js';
import { withBrowserPages } from '../../src/modules/simulations/journey-browser-steps.js';
import type { JourneyStep } from '../../src/modules/simulations/journey-stages.js';
import type { RenderedRow } from '../../src/modules/simulations/session-rendering.js';

/**
 * A run's browser steps beside its page log. The times and pages are the
 * Codex run's that compared Agentrail with Amplitude (2026-11-23): one
 * `browser_run_code` opened four tabs within 0.2 s, and Codex wrote the call
 * 4 s after the last of them loaded.
 */
const at = (seconds: number) =>
  new Date(Date.parse('2026-11-23T06:46:00.000Z') + seconds * 1000);

function browse(
  seq: number,
  seconds: number,
  tool: string,
  subject: string | null,
): JourneyStep {
  return {
    seq,
    at: at(seconds).toISOString(),
    action: 'browse',
    check: null,
    subject,
    files: [],
    callId: `call-${String(seq)}`,
    tool: `mcp__playwright__${tool}`,
    input: '{}',
    output: {
      seq: seq + 1,
      at: at(seconds).toISOString(),
      text: '',
      failed: false,
    },
  };
}

function page(seconds: number, url: string, arrived = true): BrowserPage {
  return { atMs: at(seconds).getTime(), url, screenshot: null, arrived };
}

const steps = [
  browse(43, 8.8, 'browser_navigate', 'https://www.agentrail.co/'),
  browse(46, 15.4, 'browser_evaluate', null),
  browse(99, 63.5, 'browser_run_code_unsafe', null),
];

describe("a run's browser steps", () => {
  // Fails if someone keeps the stream's call as the only step where the
  // page log names more: the three Agentrail pages one script opened would
  // be no step, no box, and no time on the product.
  it('are each page the browser log says a call reached, at its time', () => {
    const shown = withBrowserPages(steps, [
      page(6.7, 'https://www.agentrail.co/'),
      page(54.7, 'https://www.agentrail.co/pricing'),
      page(54.7, 'https://www.agentrail.co/docs'),
      page(54.9, 'https://www.agentrail.co/use-cases/agent-journeys'),
      // The pricing page drawn again: no second step.
      page(57.8, 'https://www.agentrail.co/pricing', false),
    ]);
    expect(shown.map((step) => [step.seq, step.subject, step.at])).toEqual([
      [43, 'https://www.agentrail.co/', at(8.8).toISOString()],
      [46, null, at(15.4).toISOString()],
      [99, 'https://www.agentrail.co/pricing', at(54.7).toISOString()],
      [99, 'https://www.agentrail.co/docs', at(54.7).toISOString()],
      [
        99,
        'https://www.agentrail.co/use-cases/agent-journeys',
        at(54.9).toISOString(),
      ],
    ]);
    expect(shown[1]?.onPage).toBe('https://www.agentrail.co/');
  });

  // Fails if someone tells a call's pages apart by their whole address: two
  // redirects that differ only in a token are one page as the journey shows
  // it, and would be two steps the screen cannot tell apart (Cursor's
  // Google sign-in on run 01a20621).
  it('are one step for pages that differ only in their query', () => {
    const shown = withBrowserPages(steps, [
      page(6.7, 'https://www.agentrail.co/'),
      page(54.7, 'https://accounts.google.com/signin?flow=1'),
      page(54.8, 'https://accounts.google.com/signin?flow=2'),
    ]);
    expect(shown.filter((step) => step.seq === 99)).toHaveLength(1);
  });

  // Fails if someone leaves a browser call that names no page off every
  // page: it would land on no surface, its code would be its label, and the
  // flight path would count a switch and a "went back" that never happened.
  it('put a call that reached no page on the page the browser was on, with no page log', () => {
    const shown = withBrowserPages(steps, null);
    expect(shown.map((step) => [step.subject, step.onPage])).toEqual([
      ['https://www.agentrail.co/', undefined],
      [null, 'https://www.agentrail.co/'],
      [null, 'https://www.agentrail.co/'],
    ]);
  });
});

describe('a page the browser could not load', () => {
  // Fails if someone shows Chrome's error page as a page the agent opened:
  // `chrome-error://chromewebdata/` would be a step, a box and the page the
  // next call read, where the navigation it stands for failed.
  it('is a failed step on the address the call asked for', () => {
    const asked = {
      ...browse(43, 8.8, 'browser_navigate', null),
      input: '{"url":"https://jobboard.test/"}',
    };
    const shown = withBrowserPages(
      [asked, browse(46, 15.4, 'browser_evaluate', null)],
      [page(6.7, 'chrome-error://chromewebdata/')],
    );
    expect(shown[0]).toMatchObject({
      subject: 'https://jobboard.test/',
      output: { failed: true },
    });
    expect(shown[1]?.onPage).toBeUndefined();
  });
});

describe('a page address in the journey', () => {
  // Fails if someone shows a page with its query: a token minted during the
  // run (`/verify?token=…`) would be on the screen, which the network
  // record already leaves out.
  it('is shown without its query, in the step and in the browser part', () => {
    const rows: RenderedRow[] = [
      {
        seq: 1,
        at: at(0).toISOString(),
        kind: 'browser',
        content: [
          {
            type: 'call',
            callId: 'c1',
            tool: 'mcp__playwright__browser_navigate',
            input: 'https://jobboard.test/verify?token=secret',
          },
        ],
      },
      {
        seq: 2,
        at: at(1).toISOString(),
        kind: 'web',
        content: [
          {
            type: 'call',
            callId: 'c2',
            tool: 'fetch',
            input: 'https://jobboard.test/docs/mcp.md?h=9QAA',
          },
        ],
      },
    ];
    const journey = buildJourney({
      attempt: 1,
      promptText: '',
      rows,
      damagedLines: [],
      session: new Map(),
      network: null,
      owners: null,
      browser: {
        video: false,
        videoStartedAtMs: null,
        pages: [page(0.5, 'https://jobboard.test/verify?token=secret')],
        inputs: [],
      },
    });
    const shown = journey.stages.flatMap((stage) =>
      stage.entries.flatMap((entry) => entry.steps),
    );
    expect(shown.map((step) => [step.subject, step.web])).toMatchObject([
      [
        'https://jobboard.test/verify',
        { kind: 'page', url: 'https://jobboard.test/verify' },
      ],
      [null, { kind: 'page', url: 'https://jobboard.test/docs/mcp.md' }],
    ]);
    expect(
      journey.browser !== null && 'pages' in journey.browser
        ? journey.browser.pages.map((one) => one.url)
        : [],
    ).toEqual(['https://jobboard.test/verify']);
  });
});
