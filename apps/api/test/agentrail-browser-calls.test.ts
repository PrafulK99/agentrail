// @vitest-environment jsdom
import { start } from 'agentrail-browser';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { journeyBrowserCallSchema } from '../src/modules/journey-ingest/schema.js';

const KEY = `ajp_${'k'.repeat(43)}`;
const COLLECTOR = 'https://collector.example.test/ingest/browser';
const API = 'https://api.example.test';

/**
 * The jsdom page this file runs on, as much of it as the test touches: the
 * API compiles without the DOM's types.
 */
interface Page {
  fetch: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
  history: { pushState(data: null, unused: string, url: string): void };
  document: { body: { dispatchEvent(event: object): boolean } };
  HTMLCanvasElement: { prototype: { getContext: () => null } };
  MouseEvent: new (type: string, init: object) => object;
  KeyboardEvent: new (type: string, init: object) => object;
  performance: { now(): number };
}

const page = (globalThis as unknown as { window: Page }).window;

describe('the agentrail-browser GET /agentrail.js serves', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Fails if someone tightens what POST /ingest/browser takes (a length, a
  // count, a shape) past what the pinned script sends, or pins a version
  // whose calls the collector refuses: every page with the tag would go
  // quiet. `agentrail-browser-parity.test.ts` holds the shapes; this holds
  // the bounds, on calls the script itself made.
  it('sends calls the collector takes: page views, a first-party span, behaviour and a fingerprint', async () => {
    // jsdom draws nothing: the script reads the canvas components as a
    // browser with no canvas would, as errors.
    page.HTMLCanvasElement.prototype.getContext = () => null;
    const bodies: string[] = [];
    page.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === COLLECTOR && typeof init?.body === 'string')
        bodies.push(init.body);
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const agentrail = start({
      key: KEY,
      collector: COLLECTOR,
      window: page,
      firstParty: [API],
      behaviour: true,
      fingerprint: true,
    });
    await agentrail.ready;
    page.history.pushState(null, '', '/pricing');
    await page.fetch(`${API}/v1/leaderboard`);
    for (const event of [
      new page.MouseEvent('mousemove', {
        bubbles: true,
        clientX: 10,
        clientY: 20,
      }),
      new page.MouseEvent('mousedown', { bubbles: true }),
      new page.MouseEvent('mouseup', { bubbles: true }),
      new page.MouseEvent('click', { bubbles: true }),
      new page.KeyboardEvent('keydown', { bubbles: true, key: 'a' }),
      new page.KeyboardEvent('keyup', { bubbles: true, key: 'a' }),
    ])
      page.document.body.dispatchEvent(event);
    agentrail.stop();

    const calls = bodies.map((body) =>
      journeyBrowserCallSchema.parse(JSON.parse(body)),
    );
    expect(
      new Set(calls.flatMap((call) => call.events.map((event) => event.kind))),
    ).toEqual(new Set(['page.view', 'http.client']));
    expect(calls.flatMap((call) => call.behaviour)).not.toHaveLength(0);
    expect(calls.flatMap((call) => call.fingerprints)).toHaveLength(1);
  });

  // Fails if a package update restores a clock that stops while a device
  // sleeps: a resumed page would send new work stamped hours in the past.
  it('keeps resumed page and API-call times current when the performance clock stops during sleep', async () => {
    const awake = Date.now();
    const wall = vi.spyOn(Date, 'now').mockReturnValue(awake);
    vi.spyOn(page.performance, 'now').mockReturnValue(0);
    const bodies: string[] = [];
    page.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === COLLECTOR && typeof init?.body === 'string')
        bodies.push(init.body);
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const agentrail = start({
      key: KEY,
      collector: COLLECTOR,
      window: page,
      firstParty: [API],
    });
    await agentrail.ready;

    const resumed = awake + 2 * 60 * 60_000;
    wall.mockReturnValue(resumed);
    page.history.pushState(null, '', '/after-sleep');
    await page.fetch(`${API}/v1/leaderboard`);
    agentrail.stop();

    const events = bodies.flatMap(
      (body) => journeyBrowserCallSchema.parse(JSON.parse(body)).events,
    );
    expect(
      events.find((event) => event.http?.path === '/after-sleep'),
    ).toMatchObject({ kind: 'page.view', start: resumed });
    expect(events.find((event) => event.kind === 'http.client')).toMatchObject({
      start: resumed,
      end: resumed,
    });
  });
});
