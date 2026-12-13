import type {
  journeyListResponseSchema,
  journeyListQuerySchema,
  journeySummaryResponseSchema,
  journeyInspectionReadSchema,
  journeyStepPageSchema,
  journeySourceListResponseSchema,
  agentToolSummarySchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { daysAgo, domain, hoursAgo, ids, pageOf, sampleId } from './company.js';

type Journeys = z.infer<typeof journeyListResponseSchema>;
type Journey = Journeys['items'][number];

function journeyRows(now: Date): Journey[] {
  return [
    { id: ids.journey, name: 'Claude Code', hours: 2 },
    { id: sampleId(31), name: 'Codex', hours: 5 },
    { id: sampleId(32), name: 'Cursor', hours: 9 },
  ].map(({ id, name, hours }) => ({
    id,
    actor: { kind: 'agent', name, basis: 'observed', signedIn: true },
    harness: name,
    steps: 3,
    verified: 3,
    inferred: 0,
    ambiguous: 0,
    surfaces: ['http', 'mcp'],
    entry: {
      surface: 'http',
      kind: 'request',
      http: {
        method: 'GET',
        host: `docs.${domain}`,
        path: '/quickstart/repositories',
        status: 200,
      },
    },
    startedAt: hoursAgo(now, hours + 0.02),
    endedAt: hoursAgo(now, hours),
    lastReceivedAt: hoursAgo(now, hours),
  }));
}

export function journeys(
  now: Date,
  query: z.infer<typeof journeyListQuerySchema>,
): Journeys {
  const rows = journeyRows(now).filter(
    (row) =>
      (!query.who || query.who.split(',').includes('agent')) &&
      (query.minSteps === undefined || row.steps >= query.minSteps),
  );
  return pageOf(rows, query.page, query.pageSize);
}

export function journeySummary(
  now: Date,
): z.infer<typeof journeySummaryResponseSchema> {
  const recent = journeyRows(now).map(
    ({
      id,
      actor,
      entry,
      steps,
      verified,
      inferred,
      ambiguous,
      lastReceivedAt,
    }) => ({
      id,
      actor,
      entry,
      steps,
      verified,
      inferred,
      ambiguous,
      lastReceivedAt,
    }),
  );
  return {
    total: 826,
    agents: 612,
    allProven: 674,
    withInferred: 135,
    withAmbiguous: 17,
    surfaces: [
      { surface: 'http', journeys: 826 },
      { surface: 'mcp', journeys: 492 },
    ],
    recent,
    crawlerVisits: {
      total: 230,
      byCrawler: [{ crawler: 'GPTBot', visits: 127 }],
    },
  };
}

export function journeyInspection(
  now: Date,
  id: string,
): z.infer<typeof journeyInspectionReadSchema> | undefined {
  const journey = journeyRows(now).find((row) => row.id === id);
  if (!journey) return undefined;
  return {
    journey,
    behaviour: {
      harness:
        journey.harness === null
          ? null
          : { name: journey.harness, basis: 'observed' },
      model: null,
      disagreement: null,
    },
    visualization: {
      representation: journey.id,
      computedAt: now.toISOString(),
      startedAt: journey.startedAt,
      endedAt: journey.endedAt,
      anchor: { eventId: sampleId(140), basis: 'earliest' },
      signatures: 0,
      milestones: [],
    },
  };
}

export function journeySteps(
  now: Date,
  id: string,
  limit: number,
): z.infer<typeof journeyStepPageSchema> | undefined {
  const journey = journeyRows(now).find((row) => row.id === id);
  if (!journey) return undefined;
  const requests = [
    {
      method: 'GET',
      host: `docs.${domain}`,
      path: '/quickstart/repositories',
      status: 200,
    },
    {
      method: 'GET',
      host: `api.${domain}`,
      path: '/repositories',
      status: 200,
    },
    {
      method: 'POST',
      host: `api.${domain}`,
      path: '/repositories/connect',
      status: 403,
    },
  ];
  return {
    representation: journey.id,
    items: requests.slice(0, limit).map((http, index) => {
      const at = hoursAgo(new Date(journey.endedAt), (2 - index) * 0.01);
      return {
        eventId: sampleId(140 + index),
        at,
        durationMs: 146 + index * 72,
        surface: 'http',
        kind: 'request',
        service: http.host,
        http,
        client: journey.actor.name,
        userAgent: null,
        evidence: index === 0 ? 'anchor' : 'verified',
        joinedBy: index === 0 ? null : 'trace',
        confidence: 1,
        driver: { kind: 'agent', rule: 'modality', p: 0.99, changedFrom: null },
        context: {
          isAnchor: index === 0,
          placement: 'proven',
          viaLinkId: null,
          layer: index,
          sourceAt: at,
          receivedAt: at,
          clock: { offsetMs: 0, basis: 'reference' },
          signature: null,
          registration: null,
          externalLinks: 0,
        },
      };
    }),
    nextCursor: null,
    links: [],
    edges: requests.slice(1, limit).map((_, index) => ({
      from: sampleId(140 + index),
      to: sampleId(141 + index),
      basis: 'time',
    })),
    ambiguities: [],
  };
}

export function journeySources(
  now: Date,
): z.infer<typeof journeySourceListResponseSchema> {
  return {
    items: [
      {
        id: sampleId(151),
        kind: 'node',
        label: 'Repository API',
        hint: '••••',
        surfaces: ['http', 'mcp'],
        createdAt: daysAgo(now, 28),
        lastSeenAt: hoursAgo(now, 1),
        publicKey: null,
      },
      {
        id: sampleId(152),
        kind: 'browser',
        label: 'Kestrel web app',
        hint: '••••',
        surfaces: ['browser'],
        createdAt: daysAgo(now, 24),
        lastSeenAt: hoursAgo(now, 3),
        publicKey: null,
      },
      {
        id: sampleId(153),
        kind: 'edge',
        label: 'Documentation edge',
        hint: '••••',
        surfaces: ['edge'],
        createdAt: daysAgo(now, 24),
        lastSeenAt: hoursAgo(now, 4),
        publicKey: null,
      },
    ],
    nextCursor: null,
  };
}

export function agentToolSummary(
  now: Date,
): z.infer<typeof agentToolSummarySchema> {
  const metrics = { p50Ms: 128, p95Ms: 392, p99Ms: 611 };
  return {
    window: { from: daysAgo(now, 7), to: now.toISOString() },
    current: {
      ...metrics,
      calls: 1387,
      errorRate: 0.09,
      toolErrorRate: 0.07,
      activeClients: 62,
      estimatedOutputTokens: 499320,
    },
    previous: {
      ...metrics,
      calls: 1112,
      errorRate: 0.06,
      toolErrorRate: 0.04,
      activeClients: 48,
      estimatedOutputTokens: 412360,
    },
    journeys: {
      total: 200,
      listedTools: 150,
      calledTool: 120,
      discoverBand: 'steady',
      callBand: 'half_drop',
    },
    unsupportedTransport: 0,
    authChallenges: 125,
    surfaceCounts: { mcp: 1387, webmcp: 0, cli: 0, api: 0 },
  };
}
