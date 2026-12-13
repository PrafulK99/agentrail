import { describe, expect, it } from 'vitest';
import type { InspectedJourneyStep } from '@agentrail/contracts';
import { buildJourneyMap, errorWindow } from './journey-map';
import { buildJourneyView } from './journey-view';
import { inspectionFixture } from './test/inspection';

type Shape = Pick<InspectedJourneyStep, 'surface'> &
  Partial<Pick<InspectedJourneyStep, 'cli' | 'mcp'>> & {
    host?: string | null;
    status?: number | null;
  };

// One step a second, each where its shape says.
function mapOf(shapes: readonly Shape[]) {
  const journey = inspectionFixture(shapes.length);
  journey.steps.forEach((step, index) => {
    const shape = shapes[index];
    if (shape === undefined) throw new Error('A shape per step');
    step.surface = shape.surface;
    step.cli = shape.cli ?? null;
    step.mcp = shape.mcp ?? null;
    step.http =
      shape.host === null
        ? null
        : {
            method: 'POST',
            host: shape.host ?? 'api.example.com',
            path: `/step-${index}`,
            status: shape.status ?? 200,
          };
  });
  return buildJourneyMap(buildJourneyView(journey));
}

describe('journey map', () => {
  // Fails if someone gathers a place's steps into one visit, or counts
  // visits per place rather than in the order they happened: going back to
  // the docs would vanish into the first visit, and the badges would lie.
  it('numbers each visit in order and keeps a return as its own visit', () => {
    const map = mapOf([
      { surface: 'edge', host: 'docs.example.com' },
      { surface: 'edge', host: 'docs.example.com' },
      { surface: 'http' },
      { surface: 'edge', host: 'docs.example.com' },
      { surface: 'http' },
      { surface: 'edge', host: 'docs.example.com' },
    ]);
    expect(
      map.visits.map((visit) => [
        visit.number,
        visit.place.full,
        visit.nth,
        visit.steps.length,
        visit.start,
      ]),
    ).toEqual([
      [1, 'docs.example.com', 1, 2, 0],
      [2, 'API · api.example.com', 1, 1, 2000],
      [3, 'docs.example.com', 2, 1, 3000],
      [4, 'API · api.example.com', 2, 1, 4000],
      [5, 'docs.example.com', 3, 1, 5000],
    ]);
    expect(map.places).toHaveLength(2);
    expect(map.returns).toBe(3);
  });

  // Fails if someone keys a place on its surface alone, or reads a host's
  // name: a CLI's call would sit in the API's lane, two hosts would be one,
  // and the edge's site would be called Edge.
  it.each<[string, Shape, string, string | null]>([
    [
      'an edge by its host',
      { surface: 'edge', host: 'www.example.com' },
      'www.example.com',
      'Edge',
    ],
    [
      'a CLI by its name, not as the API it called',
      { surface: 'http', cli: { name: 'acme', command: 'deploy' } },
      'CLI',
      'acme',
    ],
    ['an API call by its host', { surface: 'http' }, 'API', 'api.example.com'],
    [
      'an MCP server by its host',
      { surface: 'mcp', host: 'mcp.example.com' },
      'MCP',
      'mcp.example.com',
    ],
    [
      'a step with no host by its surface',
      { surface: 'auth', host: null },
      'Sign-in',
      null,
    ],
  ])('names %s', (_, shape, name, detail) => {
    const map = mapOf([{ surface: 'http', host: 'other.example.com' }, shape]);
    const place = map.visits[1]?.place;
    expect([place?.name, place?.detail]).toEqual([name, detail]);
    expect(map.places).toHaveLength(2);
  });

  // Fails if someone counts only HTTP errors: an MCP tool that failed behind
  // a 200 would leave its visit looking clean.
  it.each<[string, Shape, number]>([
    ['an HTTP error', { surface: 'http', status: 503 }, 1],
    [
      'a failed MCP call answered 200',
      {
        surface: 'mcp',
        mcp: { method: 'tools/call', name: 'scan', failed: true },
      },
      1,
    ],
    [
      'an MCP call whose result was not read',
      {
        surface: 'mcp',
        mcp: { method: 'tools/call', name: 'scan', failed: null },
      },
      0,
    ],
  ])('counts %s as failed where it failed', (_, shape, failed) => {
    const map = mapOf([shape]);
    expect([map.failed, map.visits[0]?.failed, map.places[0]?.failed]).toEqual([
      failed,
      failed,
      failed,
    ]);
  });

  // Fails if the errors control frames the whole journey, or only the first
  // failure, when the failures sit in one stretch of it.
  it('opens the stretch that holds the failed visits', () => {
    const map = mapOf([
      { surface: 'http' },
      { surface: 'edge', host: 'docs.example.com', status: 500 },
      { surface: 'http' },
      { surface: 'edge', host: 'docs.example.com', status: 502 },
      { surface: 'http' },
    ]);
    const window = errorWindow(map);
    const failed = map.visits.filter((visit) => visit.failed > 0);
    expect(window).not.toBeNull();
    if (window === null) return;
    for (const visit of failed)
      expect(visit.start >= window.start && visit.end <= window.end).toBe(true);
    expect(window.start).toBeGreaterThan(0);
    expect(window.end).toBeLessThan(map.duration);
  });

  // Fails if the errors control zooms into a journey whose failures already
  // span it, which would show the same picture under a different axis.
  it('leaves the journey whole when failures sit at both ends', () => {
    const map = mapOf([
      { surface: 'http', status: 500 },
      { surface: 'edge', host: 'docs.example.com' },
      { surface: 'http', status: 500 },
    ]);
    expect(errorWindow(map)).toBeNull();
  });
});
