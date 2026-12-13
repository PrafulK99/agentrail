import { describe, expect, it } from 'vitest';
import {
  buildJourneyView,
  tracePlacement,
  recordedAction,
  gapBefore,
} from './journey-view';
import { blockSpan, layoutJourney, observedGaps } from './journey-layout';
import { journeyTrace } from './journey-timeline';
import { inspectionFixture, onePage } from './test/inspection';
import { EMPTY_EVENT_FILTERS, matchingEvents } from './journey-events';
import { loadedJourney } from './loaded-journey';
import { journeysCopy } from './copy';
import { whoBuilt } from './present';

function requestTrace() {
  const detail = inspectionFixture();
  const failed = detail.steps[1];
  if (!failed?.http) throw new Error('Fixture needs an HTTP step');
  failed.http.status = 500;
  failed.http.path = '/page-0';
  return buildJourneyView(detail);
}

describe('who built the agent', () => {
  // Fails if a journey linked before behaviour was read says its harness is
  // not known, when nobody looked: the two read the same otherwise.
  it('tells nothing read from nothing known', () => {
    const none = { harness: null, model: null, disagreement: null };
    expect(whoBuilt(null).missing).toBe(journeysCopy.behaviourNotRead);
    expect(whoBuilt(none).missing).toBe(journeysCopy.behaviourNotKnown);
  });

  // Fails if the two names swap, so a reader is told the opposite of what
  // the journey showed.
  it('says what a caller calls itself, then what it behaved like', () => {
    expect(
      whoBuilt({
        harness: { name: 'Claude Code', basis: 'observed' },
        model: null,
        disagreement: { declared: 'Codex', behaved: 'Claude Code' },
      }).disagreement,
    ).toBe('Calls itself Codex, behaves like Claude Code');
  });
});

describe('observed journey rendering', () => {
  it('uses intervals for gaps and retains uncertain placement and noncausal evidence', () => {
    const detail = inspectionFixture();
    const first = detail.steps[0];
    const last = detail.steps[3];
    if (!first || !last) throw new Error('Fixture needs endpoints');
    first.durationMs = 300_000;
    first.context.placement = 'ambiguous';
    last.at = new Date(240_000).toISOString();
    detail.visualization.endedAt = new Date(300_000).toISOString();
    const view = buildJourneyView(detail);
    expect(observedGaps(view.steps)).toEqual([]);
    expect(view.byId.get(first.eventId)?.step.context.placement).toBe(
      'ambiguous',
    );
    expect(
      layoutJourney(view, true).connections.every((edge) => !edge.arrow),
    ).toBe(true);
    expect(
      tracePlacement(view, last.eventId).links.map((link) => link.id),
    ).toEqual(['link-3', 'link-2', 'link-1']);
    expect(tracePlacement(view, last.eventId).complete).toBe(true);
  });

  it('never invents links between neighboring rows or outcomes from an auth surface', () => {
    const detail = inspectionFixture();
    detail.visualization.links = [];
    const step = detail.steps[0];
    if (!step) throw new Error('Fixture needs a step');
    step.surface = 'auth';
    expect(layoutJourney(buildJourneyView(detail), true).connections).toEqual(
      [],
    );
    expect(recordedAction(step)).toBe('GET /page-0');
    step.context.registration = {
      groupRef: 'registration-1',
      phase: 'revoked',
    };
    expect(recordedAction(step)).toBe('Registration revoked');
  });

  // Fails if two sources that recorded the same action share one bar.
  it('keeps one request bar per source', () => {
    const trace = journeyTrace(requestTrace(), new Set());
    const [edge, mcp] = trace.root.children ?? [];
    expect(edge?.name).toBe('Edge');
    expect(mcp?.name).toBe('MCP');
    expect(edge?.children?.map((span) => span.id)).toContain(
      'request:edge:GET /page-0',
    );
    expect(mcp?.children?.map((span) => span.id)).toContain(
      'request:mcp:GET /page-0',
    );
    expect(
      mcp?.children?.find((span) => span.name === 'GET /page-0')?.status,
    ).toBe('failed');
  });

  // Fails if the event filters stop dimming the trace's sources that hold
  // none of the matching steps.
  it('dims the sources that hold no matching step', () => {
    const view = requestTrace();
    const filtered = journeyTrace(view, new Set(['event-0']));
    expect(filtered.root.children?.[0]?.dimmed).toBe(false);
    expect(filtered.root.children?.[1]?.dimmed).toBe(true);
  });

  // Fails if an MCP call reads as its transport again: every call to one
  // server is the same `POST /mcp`, so what it called is the only difference.
  it('names an MCP call by what it called, and a call that failed', () => {
    const step = inspectionFixture().steps[1];
    if (!step) throw new Error('Fixture needs a step');
    step.http = {
      method: 'POST',
      host: 'api.example.com',
      path: '/mcp',
      status: 200,
    };
    step.mcp = { method: 'tools/call', name: 'create_workspace', failed: true };
    expect(recordedAction(step)).toBe('Called create_workspace · failed');
    step.mcp = { method: 'tools/call', name: 'create_workspace', failed: null };
    expect(recordedAction(step)).toBe('Called create_workspace');
    step.mcp = { method: 'resources/read', name: 'docs', failed: false };
    expect(recordedAction(step)).toBe('Read resource docs');
    step.mcp = { method: 'prompts/get', name: 'summarize', failed: true };
    expect(recordedAction(step)).toBe('Got prompt summarize · failed');
  });

  // Fails if a CLI's request reads as its route again: an agent running
  // `acme deploy create` and `acme deploy list` would both be `POST /v1/…`,
  // and the command it ran is what a journey is read by.
  it('names a CLI request by the command the CLI ran', () => {
    const step = inspectionFixture().steps[1];
    if (!step) throw new Error('Fixture needs a step');
    step.http = {
      method: 'POST',
      host: 'api.example.com',
      path: '/v1/deployments',
      status: 201,
    };
    step.cli = { name: 'acme', command: 'deploy create' };
    expect(recordedAction(step)).toBe('acme deploy create');
    step.cli = { name: 'acme', command: null };
    expect(recordedAction(step)).toBe('POST /v1/deployments');
  });

  it('bounds dense graph rendering without losing events', () => {
    for (const count of [1000, 5000]) {
      const view = buildJourneyView(inspectionFixture(count));
      const graph = layoutJourney(view, true);
      expect(graph.nodes.length).toBeLessThanOrEqual(100);
      expect(graph.connections.length).toBeLessThanOrEqual(200);
      expect(graph.nodes.flatMap((node) => node.events)).toHaveLength(count);
      expect(view.steps).toHaveLength(count);
    }
  });
});

// Fails if a lane block draws only the first event, so later calls in the
// same group look like they never happened.
it('keeps a grouped lane block open until its latest event ends', () => {
  expect(
    blockSpan([
      { start: 1_000, end: 2_000 },
      { start: 5_000, end: 8_000 },
    ]),
  ).toEqual({ start: 1_000, end: 8_000 });
});

it('draws selected recorded intervals at their corrected bounds and keeps points distinct', () => {
  const detail = inspectionFixture();
  const first = detail.steps[0];
  if (!first) throw new Error('Fixture needs an event');
  first.durationMs = 300_000;
  detail.visualization.endedAt = new Date(300_000).toISOString();
  const graph = layoutJourney(buildJourneyView(detail), true, first.eventId);
  const interval = graph.observations.find(
    (item) => item.eventId === first.eventId,
  );
  expect(interval).toMatchObject({ start: 0, end: 300_000, kind: 'interval' });
  expect(interval?.endX).toBeGreaterThan(interval?.startX ?? Infinity);
  expect(
    layoutJourney(buildJourneyView(inspectionFixture(1)), true).observations[0]
      ?.kind,
  ).toBe('point');
});

it('bounds visible gap marks while preserving the full compressed time scale', () => {
  const detail = inspectionFixture(1000);
  for (const [index, step] of detail.steps.entries())
    step.at = new Date(index * 60_000).toISOString();
  detail.visualization.endedAt = new Date(999 * 60_000).toISOString();
  const view = buildJourneyView(detail);
  const graph = layoutJourney(view, true);
  const selected = view.byId.get('event-999');
  if (!selected) throw new Error('Fixture needs last event');
  expect(gapBefore(view, selected)).toEqual({
    start: 998 * 60_000,
    end: 999 * 60_000,
  });
  const preceding = view.byId.get('event-998');
  if (!preceding) throw new Error('Fixture needs preceding event');
  preceding.start = selected.start;
  preceding.end = selected.start;
  expect(gapBefore(view, selected)).toEqual({
    start: 997 * 60_000,
    end: 999 * 60_000,
  });
  expect(graph.gapCount).toBe(999);
  expect(graph.gaps.length).toBeLessThanOrEqual(40);
  expect(graph.nodes.flatMap((node) => node.events)).toHaveLength(1000);
  expect(graph.ticks.at(-1)?.x).toBe(graph.width - 48);
});

// Fails if placement filters treat diagnostic storage context as current
// membership evidence; ordinary activity must still match the same filter.
it.each(['proven', 'inferred', 'ambiguous'] as const)(
  'keeps diagnostic %s context inspectable without matching its placement filter',
  (placement) => {
    const detail = inspectionFixture(2);
    const [diagnostic, activity] = detail.steps;
    if (!diagnostic || !activity) throw new Error('Fixture needs both steps');
    diagnostic.diagnostic = true;
    diagnostic.context.placement = placement;
    activity.context.placement = placement;
    const view = buildJourneyView(detail);
    expect(
      matchingEvents(view, EMPTY_EVENT_FILTERS).map(
        (event) => event.step.eventId,
      ),
    ).toEqual(['event-0', 'event-1']);
    expect(
      matchingEvents(view, { ...EMPTY_EVENT_FILTERS, placement }).map(
        (event) => event.step.eventId,
      ),
    ).toEqual(['event-1']);
    expect(view.byId.get('event-0')?.step.context.placement).toBe(placement);
    expect(view.steps).toHaveLength(2);
  },
);

it('filters recorded HTTP errors without changing the graph or replay dataset', () => {
  const detail = inspectionFixture();
  for (const [index, step] of detail.steps.entries())
    if (step.http) step.http.status = [200, 404, 503, null][index] ?? null;
  const view = buildJourneyView(detail);
  expect(
    matchingEvents(view, { ...EMPTY_EVENT_FILTERS, errorsOnly: true }).map(
      (event) => event.step.eventId,
    ),
  ).toEqual(['event-1', 'event-2']);
  expect(view.steps).toHaveLength(4);
});

// Fails if a link reaching across a page edge is counted twice, an order edge
// names a step not read yet, or the graph stretches to the unread journey's
// end: both pages carry the link, and the view must stay a true prefix.
it('joins pages into one view of what has been read', () => {
  const whole = inspectionFixture(4);
  const { steps, visualization } = whole;
  const crossing = visualization.links[1];
  if (crossing === undefined) throw new Error('Fixture needs a link');
  const edge = { from: 'event-1', to: 'event-2', basis: 'time' } as const;
  const first = {
    ...onePage(whole),
    items: steps.slice(0, 2),
    links: [crossing],
    edges: [edge],
  };
  const second = {
    ...onePage(whole),
    items: steps.slice(2, 3),
    links: [crossing],
    edges: [edge],
  };
  const facts = {
    journey: { ...whole.journey, steps: 4 },
    behaviour: whole.behaviour,
    visualization: {
      representation: visualization.representation,
      computedAt: visualization.computedAt,
      startedAt: visualization.startedAt,
      endedAt: new Date(9_000_000).toISOString(),
      anchor: visualization.anchor,
      signatures: 0,
      milestones: [],
    },
  };
  const oneRead = loadedJourney(facts, [first]);
  expect(oneRead.visualization.order.edges).toEqual([]);
  const view = buildJourneyView(loadedJourney(facts, [first, second]));
  expect(view.inspection.visualization.links).toEqual([crossing]);
  expect(view.linksByEvent.get('event-2')).toEqual([crossing]);
  expect(view.inspection.visualization.order.edges).toEqual([edge]);
  expect(view.inspection.visualization.order.layers).toEqual([
    ['event-0'],
    ['event-1'],
    ['event-2'],
  ]);
  expect(view.end).toBe(2_000);
});

// Fails if a proven step's path that runs into unread steps reads as evidence
// that is missing: on a long journey that signs in late, that is every step.
it('tells a path that reaches unread steps from one whose links run out', () => {
  const detail = inspectionFixture(4);
  const whole = buildJourneyView(detail);
  expect(tracePlacement(whole, 'event-3').unread).toBe(false);
  const partial = {
    ...detail,
    steps: detail.steps.slice(2),
  };
  const view = buildJourneyView(partial);
  expect(tracePlacement(view, 'event-3')).toMatchObject({
    complete: false,
    unread: true,
  });
});
