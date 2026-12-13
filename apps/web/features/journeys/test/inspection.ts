import type {
  InspectedJourneyStep,
  JourneyStepPage,
} from '@agentrail/contracts';
import type { LoadedJourney } from '../loaded-journey';

export function inspectionFixture(count = 4): LoadedJourney {
  const steps: InspectedJourneyStep[] = Array.from(
    { length: count },
    (_, index) => ({
      eventId: `event-${index}`,
      at: new Date(index * 1000).toISOString(),
      durationMs: null,
      surface: index % 2 === 0 ? 'edge' : 'mcp',
      kind: 'http.request',
      service: 'test-service',
      http: {
        method: 'GET',
        host: 'docs.example.com',
        path: `/page-${index}`,
        status: 200,
      },
      client: null,
      userAgent: null,
      evidence: index === 0 ? 'anchor' : 'inferred',
      joinedBy: index === 0 ? null : 'inferred',
      confidence: 0.6,
      driver: null,
      context: {
        isAnchor: index === 0,
        placement: index === 0 ? 'proven' : 'inferred',
        viaLinkId: index === 0 ? null : `link-${index}`,
        layer: index,
        sourceAt: new Date(index * 1000).toISOString(),
        receivedAt: new Date(10_000 + index * 1000).toISOString(),
        clock: { offsetMs: null, basis: 'unavailable' },
        signature: null,
        registration: null,
        externalLinks: 0,
      },
    }),
  );
  return {
    journey: {
      id: 'journey-test',
      actor: {
        kind: 'agent',
        name: 'Claude Code',
        basis: 'declared',
        signedIn: false,
      },
      harness: null,
      steps: count,
      verified: 1,
      inferred: count - 1,
      ambiguous: 0,
      surfaces: ['edge', 'mcp'],
      entry: { surface: 'edge', kind: 'http.request', http: null },
      startedAt: new Date(0).toISOString(),
      endedAt: new Date((count - 1) * 1000).toISOString(),
      lastReceivedAt: new Date(20_000).toISOString(),
    },
    behaviour: {
      harness: { name: 'Claude Code', basis: 'observed' },
      model: null,
      disagreement: null,
    },
    steps,
    visualization: {
      representation: 'first',
      computedAt: new Date(30_000).toISOString(),
      startedAt: new Date(0).toISOString(),
      endedAt: new Date((count - 1) * 1000).toISOString(),
      anchor: { eventId: 'event-0', basis: 'earliest' },
      signatures: 0,
      milestones: [],
      order: { layers: steps.map((step) => [step.eventId]), edges: [] },
      links: steps.slice(1).map((step, index) => ({
        id: `link-${index + 1}`,
        from: `event-${index}`,
        to: step.eventId,
        rule: 'inferred',
        status: 'active',
        causal: false,
        checks: [],
        estimate: 0.6,
      })),
      ambiguities: [],
    },
  };
}

// The journey as the API sends it: one page, with nothing further to read.
export function onePage(loaded: LoadedJourney): JourneyStepPage {
  return {
    representation: loaded.visualization.representation,
    items: loaded.steps,
    nextCursor: null,
    links: loaded.visualization.links,
    edges: loaded.visualization.order.edges,
    ambiguities: loaded.visualization.ambiguities,
  };
}
