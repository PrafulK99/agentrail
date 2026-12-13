import type {
  InspectedJourneyStep,
  JourneySurface,
} from '@agentrail/contracts';
import { journeysCopy } from './copy';
import { mapCopy } from './map-copy';
import {
  stepFailed,
  type ObservedJourneyView,
  type ObservedStep,
} from './journey-view';

// Where a step happened: its recorded surface and host. A CLI's request is
// its CLI, by name, wherever it was sent. No rule reads a host's name.
export type JourneyMapPlace = {
  key: string;
  glyph: JourneySurface | 'cli';
  name: string;
  detail: string | null;
  // The name a list gives it on one line: an edge by its host alone.
  full: string;
  visits: JourneyMapVisit[];
  steps: number;
  failed: number;
  time: number;
};

// A run of consecutive steps at one place, in journey order. `nth` above one
// is a return to a place the agent had been before.
export type JourneyMapVisit = {
  number: number;
  nth: number;
  place: JourneyMapPlace;
  steps: ObservedStep[];
  // Milliseconds from the journey's start.
  start: number;
  end: number;
  failed: number;
};

export type JourneyMap = ReturnType<typeof buildJourneyMap>;

function placeOf(step: InspectedJourneyStep) {
  const host = step.http?.host ?? null;
  if (step.surface === 'http' && step.cli != null)
    return {
      key: `cli\u0000${step.cli.name}`,
      glyph: 'cli' as const,
      name: mapCopy.cli,
      detail: step.cli.name,
    };
  const kind = journeysCopy.surfaceLabel(step.surface);
  const key = `${step.surface}\u0000${host ?? ''}`;
  // An edge serves a site, so its host is the place and Edge says how.
  if (step.surface === 'edge' && host !== null)
    return { key, glyph: step.surface, name: host, detail: kind };
  return { key, glyph: step.surface, name: kind, detail: host };
}

// Covers the steps read, in the order the page holds them, as the trace does.
export function buildJourneyMap(view: ObservedJourneyView) {
  const places = new Map<string, JourneyMapPlace>();
  const visits: JourneyMapVisit[] = [];
  let current: JourneyMapVisit | undefined;
  for (const event of view.steps) {
    const found = placeOf(event.step);
    const start = Math.max(0, event.start - view.start);
    const end = Math.max(start, event.end - view.start);
    const failed = stepFailed(event.step) ? 1 : 0;
    if (current?.place.key !== found.key) {
      let place = places.get(found.key);
      if (place === undefined) {
        place = {
          ...found,
          full:
            found.glyph === 'edge' || found.detail === null
              ? found.name
              : `${found.name} · ${found.detail}`,
          visits: [],
          steps: 0,
          failed: 0,
          time: 0,
        };
        places.set(found.key, place);
      }
      current = {
        number: visits.length + 1,
        nth: place.visits.length + 1,
        place,
        steps: [],
        start,
        end,
        failed: 0,
      };
      visits.push(current);
      place.visits.push(current);
    }
    current.steps.push(event);
    current.start = Math.min(current.start, start);
    current.end = Math.max(current.end, end);
    current.failed += failed;
    current.place.steps += 1;
    current.place.failed += failed;
  }
  for (const visit of visits) visit.place.time += visit.end - visit.start;
  return {
    // When the journey began: a step's offset is its start less this.
    origin: view.start,
    places: [...places.values()],
    visits,
    duration: Math.max(0, view.end - view.start),
    returns: visits.filter((visit) => visit.nth > 1).length,
    failed: visits.reduce((total, visit) => total + visit.failed, 0),
  };
}

// The stretch that holds every failed visit, opened on the chart when that
// stretch is not the whole journey. Null when nothing failed, or when the
// failures already span it: zooming would show the same picture.
export function errorWindow(
  map: JourneyMap,
): { start: number; end: number } | null {
  if (map.duration <= 0) return null;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const visit of map.visits) {
    if (visit.failed === 0) continue;
    start = Math.min(start, visit.start);
    end = Math.max(end, visit.end);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const pad = Math.max((end - start) * 0.12, map.duration * 0.04, 1);
  const window = {
    start: Math.max(0, start - pad),
    end: Math.min(map.duration, end + pad),
  };
  if (window.end - window.start >= map.duration * 0.98) return null;
  return window;
}
