// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JourneyStepPage } from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { inspectionCopy as copy } from './inspection-copy';
import { JourneyInspectionSession } from './journey-inspection';
import type { LoadedJourney } from './loaded-journey';
import { inspectionFixture, onePage } from './test/inspection';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));

// Each representation's steps, read whole: paging has its own test.
const read = new Map<string, JourneyStepPage>();
vi.mock('../../api/journeys/queries', () => ({
  useJourneyStepPages: (_journeyId: string, representation: string) => ({
    data: { pages: [read.get(representation)] },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetching: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: () => Promise.resolve(),
  }),
}));

function session(incoming: LoadedJourney) {
  read.set(incoming.visualization.representation, onePage(incoming));
  return createElement(
    TooltipProvider,
    null,
    createElement(JourneyInspectionSession, {
      incoming,
      back: '/journeys',
      refreshing: false,
      refresh: () => {},
    }),
  );
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const motion = new EventTarget();
  vi.stubGlobal('matchMedia', () =>
    Object.assign(motion, {
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
    }),
  );
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  window.history.replaceState(null, '', '/journeys/test?event=event-1');
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function click(text: string) {
  const button = [...container.querySelectorAll('button')].find(
    (element) =>
      element.textContent === text ||
      element.getAttribute('aria-label') === text,
  );
  if (!button) throw new Error(`No button ${text}`);
  act(() => button.click());
}
// The replay's scrubber, in seconds of the journey's own time.
function slider() {
  const scrub = container.querySelector('[role="slider"]');
  if (!scrub) throw new Error('No replay scrubber');
  return {
    value: scrub.getAttribute('aria-valuenow'),
    max: scrub.getAttribute('aria-valuemax'),
  };
}

// Fails if refetched data silently replaces a held inspection or an accepted
// representation reuses the running replay/selection state from the old one.
it('holds incoming evidence, then accepts it with replay reset and a surviving URL selection', () => {
  const initial = inspectionFixture();
  const refreshed = inspectionFixture(6);
  refreshed.visualization.representation = 'second';
  const render = (incoming: LoadedJourney) =>
    act(() => root.render(session(incoming)));
  render(initial);
  click('Play');
  expect(slider().value).toBe('0');
  render(refreshed);
  expect(slider().max).toBe('3');
  expect(container.textContent).toContain(copy.updateAvailable);
  click('Apply update');
  expect(slider().max).toBe('5');
  expect(slider().value).toBe('5');
  expect(window.location.search).toContain('event=event-1');
  const removed = inspectionFixture(1);
  removed.visualization.representation = 'third';
  render(removed);
  click('Apply update');
  expect(container.textContent).toContain(
    'The selected event is no longer in this journey.',
  );
  click('Dismiss');
  expect(window.location.search).not.toContain('event=');
});

describe('replay lifecycle', () => {
  // Fails if playback keeps running in a hidden tab or leaves its interval
  // alive when a workspace/journey transition unmounts the inspection.
  it('pauses while hidden and releases playback timers on unmount', () => {
    act(() => root.render(session(inspectionFixture())));
    const baseline = vi.getTimerCount();
    click('Play');
    expect(vi.getTimerCount()).toBeGreaterThan(baseline);
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: true,
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(container.querySelector('button[aria-label="Pause"]')).toBeNull();
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    click('Play');
    act(() => root.unmount());
    root = createRoot(container);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// Fails if the event table renders every event instead of a bounded page.
// A few thousand waterfall rows are slow in jsdom; the bound is the assertion.
it('keeps dense journeys inspectable without rendering thousands of table rows', () => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/journeys/test?view=events');
  for (const count of [1000, 5000]) {
    const incoming = inspectionFixture(count);
    const started = performance.now();
    act(() =>
      root.render(createElement('div', { key: count }, session(incoming))),
    );
    expect(container.querySelectorAll('tbody tr').length).toBeLessThanOrEqual(
      50,
    );
    expect(container.textContent).toContain(copy.resultCount(count, count));
    console.info('Dense inspection', {
      events: count,
      payloadBytes: new TextEncoder().encode(JSON.stringify(incoming)).length,
      renderMs: Math.round(performance.now() - started),
      rows: container.querySelectorAll('tbody tr').length,
    });
  }
}, 20_000);

// Fails if Escape no longer clears the selected event, or if it clears one
// while a text field is focused.
it('clears the selected event on Escape', () => {
  act(() => root.render(session(inspectionFixture())));
  const aside = () => container.querySelector('aside')?.textContent ?? '';
  expect(aside()).not.toContain(copy.selectEvent);
  // Any text field on the page, as one in a filter would be.
  const search = document.createElement('input');
  container.append(search);
  act(() => {
    search.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  expect(window.location.search).toContain('event=event-1');
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  expect(window.location.search).not.toContain('event=');
  expect(aside()).toContain(copy.selectEvent);
});

it('does not describe an ambiguous anchor’s proof score as a model estimate', () => {
  window.history.replaceState(null, '', '/journeys/test?event=event-0');
  const incoming = inspectionFixture();
  const anchor = incoming.steps[0];
  if (!anchor) throw new Error('Fixture needs an anchor');
  anchor.context.placement = 'ambiguous';
  anchor.confidence = 1;
  act(() => root.render(session(incoming)));
  expect(container.querySelector('aside')?.textContent).not.toContain(
    '100% model estimate',
  );
  expect(container.querySelector('aside')?.textContent).toContain('Ambiguous');
});

// Fails if someone shows a model estimate for a step only a nested call
// placed: no model weighed it, so a percentage would be a number nobody
// measured.
it('gives no model estimate for a step a nested call placed', () => {
  window.history.replaceState(null, '', '/journeys/test?event=event-1');
  const incoming = inspectionFixture();
  const step = incoming.steps[1];
  const link = incoming.visualization.links[0];
  if (!step || !link) throw new Error('Fixture needs a joined step');
  step.joinedBy = 'nested_call';
  step.confidence = 1;
  link.rule = 'nested_call';
  link.estimate = null;
  act(() => root.render(session(incoming)));
  const aside = container.querySelector('aside')?.textContent ?? '';
  expect(aside).not.toContain('100% model estimate');
  expect(aside).toContain(copy.rule('nested_call'));
});

it('identifies ambiguous individual events and mixed groups in the graph', () => {
  const incoming = inspectionFixture();
  const anchor = incoming.steps[0];
  if (!anchor) throw new Error('Fixture needs an anchor');
  anchor.context.placement = 'ambiguous';
  const render = (key: number) =>
    act(() => root.render(createElement('div', { key }, session(incoming))));
  render(0);
  expect(
    [...container.querySelectorAll('[role="treeitem"]')].some((row) =>
      row.getAttribute('aria-label')?.includes('Ambiguous'),
    ),
  ).toBe(true);
  for (const step of incoming.steps) {
    step.at = new Date(0).toISOString();
    step.surface = 'edge';
    // Same action, so the trace draws them as one group.
    if (step.http) step.http = { ...step.http, path: '/same' };
  }
  render(1);
  expect(
    [...container.querySelectorAll('[role="treeitem"]')].some((row) =>
      row.getAttribute('aria-label')?.includes('1 ambiguous'),
    ),
  ).toBe(true);
});

// Fails if event details stop rendering the recorded driver handoff, even
// when the selected event is beyond the list's short preview.
it('shows recorded driver handoffs in selected event details without inventing absent ones', () => {
  window.history.replaceState(null, '', '/journeys/test?event=event-6');
  const cases = [
    {
      kind: 'agent',
      changedFrom: 'person',
      handoff: 'Driver changed: person to agent',
    },
    {
      kind: 'person',
      changedFrom: 'agent',
      handoff: 'Driver changed: agent to person',
    },
    { kind: 'agent', changedFrom: null, handoff: null },
    { kind: null, changedFrom: null, handoff: null },
  ] as const;
  for (const [index, scenario] of cases.entries()) {
    const incoming = inspectionFixture(8);
    const step = incoming.steps[6];
    if (!step) throw new Error('Fixture needs an event beyond the preview');
    step.surface = 'browser';
    step.kind = 'page.view';
    step.driver =
      scenario.kind === null
        ? null
        : {
            kind: scenario.kind,
            changedFrom: scenario.changedFrom,
            rule: 'model',
            p: 0.8,
          };
    act(() =>
      root.render(createElement('div', { key: index }, session(incoming))),
    );
    const inspector = container.querySelector('aside');
    expect(inspector?.textContent).toContain('GET /page-6');
    if (scenario.handoff === null)
      expect(inspector?.textContent).not.toContain('Driver changed:');
    else expect(inspector?.textContent).toContain(scenario.handoff);
  }
});

// Fails if the inspector treats a diagnostic's storage anchor as proof of a
// journey: the user would see a proven path for a refused transport attempt.
it('labels a retained transport diagnostic without claiming linkage proof', () => {
  window.history.replaceState(null, '', '/journeys/test?event=event-0');
  const diagnostic = inspectionFixture(1);
  diagnostic.journey.diagnostic = true;
  const step = diagnostic.steps[0];
  if (!step) throw new Error('Expected diagnostic fixture step');
  step.diagnostic = true;
  act(() => root.render(session(diagnostic)));
  expect(container.textContent).toContain('Refused connection');
  expect(container.textContent).toContain('not counted as a journey');
  expect(container.textContent).not.toContain('1 proven');
  expect(container.textContent).not.toContain('1 verified');
  expect(container.querySelector('aside')?.textContent).not.toContain('Proven');
  expect(container.querySelector('aside')?.textContent).not.toContain('Anchor');
});

function tab(name: string) {
  const trigger = [...container.querySelectorAll('[role="tab"]')].find(
    (element) => element.textContent === name,
  );
  if (!trigger) throw new Error(`No tab ${name}`);
  return trigger;
}

// Fails if the events table goes back under the trace, the Events tab loses
// its own address, its filters stop opening in the right sheet, or a row no
// longer opens its step in the Trace.
it('keeps the events in their own tab, filtered from a right sheet', () => {
  window.history.replaceState(null, '', '/journeys/test');
  act(() => root.render(session(inspectionFixture())));
  expect(container.textContent).not.toContain(copy.action);
  click(copy.seeAllEvents);
  expect(new URLSearchParams(window.location.search).get('view')).toBe(
    'events',
  );
  expect(tab(copy.eventsTab).getAttribute('aria-selected')).toBe('true');
  expect(container.textContent).toContain(copy.action);
  expect(container.textContent).toContain(copy.resultCount(4, 4));
  click('Filter');
  const sheet = document.querySelector('[role="dialog"]');
  if (!sheet) throw new Error('No filter sheet');
  expect(sheet.textContent).toContain('Filters');
  const mcp = [
    ...sheet.querySelectorAll(`[aria-label="${copy.source}"] button`),
  ].find((chip) => chip.textContent === 'MCP');
  if (!(mcp instanceof HTMLButtonElement)) throw new Error('No MCP source');
  act(() => mcp.click());
  const show = [...sheet.querySelectorAll('button')].find(
    (button) => button.textContent === 'Show results',
  );
  if (!show) throw new Error('No Show results');
  act(() => show.click());
  expect(container.textContent).toContain(copy.resultCount(2, 4));
  click(copy.inspect(1, 'GET /page-1'));
  const params = new URLSearchParams(window.location.search);
  expect(params.get('view')).toBeNull();
  expect(params.get('event')).toBe('event-1');
  expect(tab(copy.eventsTab).getAttribute('aria-selected')).toBe('false');
});

// Fails if the replay goes back to a fixed-length playback (a minute-long
// journey once played in 7 seconds), loses a speed, opens at another one, or
// grows a box beside the bar.
it('replays the journey in its own time at 1×, 4× or 16×, opening at 4×', () => {
  window.history.replaceState(null, '', '/journeys/test');
  act(() => root.render(session(inspectionFixture(61))));
  const speeds = [...container.querySelectorAll('[role="radio"]')];
  expect(speeds.map((speed) => speed.textContent)).toEqual(['1×', '4×', '16×']);
  expect(
    speeds.find((speed) => speed.getAttribute('aria-checked') === 'true')
      ?.textContent,
  ).toBe('4×');
  expect(container.textContent).toContain('1:00 / 1:00');
  click('Play');
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(slider().value).toBe('4');
  expect(container.textContent).toContain('0:04 / 1:00');
  const fastest = speeds.find((speed) => speed.textContent === '16×');
  if (!(fastest instanceof HTMLButtonElement)) throw new Error('No 16×');
  act(() => fastest.click());
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(slider().value).toBe('20');
  expect(container.textContent).not.toContain('Plays for');
});

// Fails if a number the stat strip shows comes back in the header, the
// summary or a tab: the step count beside the name, "Took …", a share proven
// in the summary, or a count on Trace, Map or Events.
it('shows each of the journey’s numbers once, in the stat strip', () => {
  window.history.replaceState(null, '', '/journeys/test');
  act(() => root.render(session(inspectionFixture(37))));
  expect(
    [...container.querySelectorAll('[role="tab"]')].map(
      (trigger) => trigger.textContent,
    ),
  ).toEqual(['Trace', 'Map', 'Events']);
  const header = container.querySelector('[data-tour="actor"]')?.textContent;
  expect(header).not.toMatch(/\d+ steps?|Took/);
  const summary = container.querySelector(
    `[aria-label="${copy.summary}"]`,
  )?.textContent;
  expect(summary).not.toMatch(/%|proven/);
  const facts = container.querySelector(`[aria-label="${copy.facts}"]`);
  const steps = [...(facts?.querySelectorAll('dt') ?? [])].find(
    (term) => term.textContent === 'Steps',
  );
  expect(steps?.nextElementSibling?.textContent).toBe('37');
  expect(container.textContent).not.toContain('37 steps');
});
