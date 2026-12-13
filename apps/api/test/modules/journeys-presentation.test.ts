import type { JourneyStep } from '@agentrail/contracts';
import { NESTED_CALL } from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';
import { presentJourneySteps } from '../../src/modules/journey-linking/journeys-presentation.js';
import { stepsForReader } from '../../src/modules/journey-linking/journeys-reader.js';
import type { LinkedJourneyDetail } from '../../src/modules/journey-linking/output.js';
import { baseEvent } from '../support/journey-paired-fixture.js';

function example() {
  const source = baseEvent;
  const secret = 'private-session-identifier';
  const events = ['a', 'b'].map((id, i) => ({
    ...source,
    id,
    start: 10_000 + i * 1000,
    observedAt: 20_000,
    resource: { serviceName: 'api', serviceInstanceId: 'instance' },
    registration: {
      id: 'private-registration',
      phase: i === 0 ? ('created' as const) : ('claim_completed' as const),
      claimedBy: null,
    },
  }));
  const detail: LinkedJourneyDetail = {
    journey: {
      id: 'j',
      anchor: { eventId: 'a', basis: 'earliest' },
      events: [
        { eventId: 'a', state: 'ambiguous', p: 0.4, via: null },
        { eventId: 'b', state: 'inferred', p: 0.6, via: secret },
      ],
      order: { layers: [['a', 'b']], edges: [] },
    },
    links: [
      {
        id: secret,
        from: 'a',
        to: 'b',
        rule: 'session',
        status: 'active',
        causal: false,
        identifier: secret,
        checks: [],
        p: null,
        evidence: null,
        lane: null,
        reason: null,
      },
      {
        id: 'outside',
        from: 'b',
        to: 'outside-event',
        rule: 'trace_link',
        status: 'directional',
        causal: true,
        identifier: 'private-span',
        checks: [],
        p: null,
        evidence: null,
        lane: null,
        reason: null,
      },
    ],
    ambiguities: [
      {
        eventId: 'a',
        candidates: ['accessible', 'inaccessible'],
        reason: 'private-reason',
      },
    ],
    clockOffsets: [
      {
        instance: 'instance',
        reference: 'clock',
        offsetMs: 10_000,
        basis: 'containment',
      },
    ],
  };
  const steps: JourneyStep[] = events.map((event, i) => ({
    eventId: event.id,
    at: new Date(i * 1000).toISOString(),
    durationMs: i === 0 ? 5000 : null,
    surface: event.surface,
    kind: event.kind,
    service: 'api',
    http: null,
    client: null,
    userAgent: null,
    evidence: i === 0 ? 'anchor' : 'inferred',
    joinedBy: i === 0 ? null : 'session',
    confidence: 0.6,
    driver: null,
  }));
  return {
    steps,
    detail,
    events,
    layers: new Map([
      ['a', 0],
      ['b', 0],
    ]),
    inJourney: new Set(['a', 'b']),
    runId: 'internal-run',
    accessibleJourneyIds: new Set(['accessible']),
  };
}

describe('customer journey inspection', () => {
  // Fails if anchor identity or the last proof overrides actual placement.
  it('preserves ambiguous anchors and inferred proof paths', () => {
    const inspected = presentJourneySteps(example());
    expect(inspected.items.map((step) => step.context.placement)).toEqual([
      'ambiguous',
      'inferred',
    ]);
    expect(inspected.items[1]?.context.viaLinkId).toBe(inspected.links[0]?.id);
    expect(
      inspected.items.map((step) => step.context.registration?.phase),
    ).toEqual(['created', 'claim_completed']);
  });

  // Fails if a raw internal link id, cross-journey endpoint, candidate or
  // registration identifier is spread into the customer projection, or if a
  // registration group stops being one group on the page.
  it('exposes only local links and scoped alternatives, with opaque references', () => {
    const inspected = presentJourneySteps(example());
    expect(inspected.links).toHaveLength(1);
    expect(inspected.ambiguities).toEqual([{ eventId: 'a', alternatives: 1 }]);
    expect(inspected.items[1]?.context.externalLinks).toBe(1);
    expect(JSON.stringify(inspected)).not.toMatch(
      /private-|outside-event|inaccessible|internal-run/,
    );
    const [first, second] = inspected.items.map(
      (step) => step.context.registration?.groupRef,
    );
    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  // Fails if someone shows a nested call's link as the model's inference, or
  // gives it the model estimate its `p` would read as: no model weighed it.
  it('names a nested call’s link apart, with no estimate', () => {
    expect(nestedCallPage().links[0]).toMatchObject({
      rule: 'nested_call',
      estimate: null,
    });
  });

  // Fails if someone sends `nested_call` to a reader that did not opt in: a
  // web build from before it refuses the whole page of steps.
  it('reads a nested call as inferred to a reader that did not opt in', () => {
    const reader = {
      diagnostics: true,
      mcp: true,
      cli: true,
      scriptedInput: true,
    };
    const page = { ...nestedCallPage(), representation: 'r', nextCursor: null };
    const older = stepsForReader(page, { ...reader, nestedCall: false });
    expect(older.links[0]?.rule).toBe('inferred');
    expect(older.items[1]?.joinedBy).toBe('inferred');
    const current = stepsForReader(page, { ...reader, nestedCall: true });
    expect(current.links[0]?.rule).toBe('nested_call');
    expect(current.items[1]?.joinedBy).toBe('nested_call');
  });
});

/** The example's second step placed by a nested call instead of a session. */
function nestedCallPage() {
  const input = example();
  const [placing, ...rest] = input.detail.links;
  if (placing === undefined) throw new Error('The example places b.');
  const nested = {
    ...placing,
    rule: 'inferred' as const,
    identifier: NESTED_CALL,
    p: 1,
    evidence: [{ name: 'open_requests', value: 1, contribution: 0 }],
  };
  return presentJourneySteps({
    ...input,
    steps: input.steps.map((step, i) =>
      i === 0 ? step : { ...step, joinedBy: 'nested_call' as const },
    ),
    detail: { ...input.detail, links: [nested, ...rest] },
  });
}
